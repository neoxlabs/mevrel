/// post_login_send_fixes_test.dart — 回归测试 (Android 4.3.1):
///   1) OpenAiToolConnector 收到 HTTP 401 时触发 onUnauthorized 刷新并重试一次
///   2) 二次仍 401 时不再无限重试, 正确向上抛 ChatBackendException(statusCode: 401)
///   3) liveModelId 对空串 / 'auto' 等隐藏占位模型解析到真实可用聊天模型 (不发 'auto')
library;

import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:neox_agent_sdk/neox_agent_sdk.dart' as sdk;
import 'package:neox_app/core/llm/chat_backend.dart';
import 'package:neox_app/core/llm/llm_http.dart';
import 'package:neox_app/core/local_agent/model_gateway_client.dart';
import 'package:neox_app/core/local_agent/openai_tool_connector.dart';
import 'package:neox_app/features/home/state/selected_model_provider.dart';

class _ScriptedHttpClient extends http.BaseClient {
  _ScriptedHttpClient(this._handler);

  final Future<http.StreamedResponse> Function(http.BaseRequest req, int call)
      _handler;
  int calls = 0;
  final List<Map<String, String>> seenHeaders = [];

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) {
    calls += 1;
    seenHeaders.add(Map<String, String>.from(request.headers));
    return _handler(request, calls);
  }
}

http.StreamedResponse _sseResponse(List<String> lines, {int status = 200}) {
  final payload = utf8.encode('${lines.join('\n\n')}\n\n');
  return http.StreamedResponse(
    Stream<List<int>>.value(payload),
    status,
    headers: const {'content-type': 'text/event-stream'},
  );
}

void main() {
  group('OpenAiToolConnector 401 auto-refresh retry', () {
    test('retries once after onUnauthorized and succeeds with refreshed token',
        () async {
      var token = 'stale-oauth-jwt-no-fp';
      var refreshCalls = 0;

      final client = _ScriptedHttpClient((req, call) async {
        if (call == 1) {
          return http.StreamedResponse(
            Stream<List<int>>.value(
              utf8.encode('{"error":{"message":"no fp claim; please re-login"}}'),
            ),
            401,
          );
        }
        return _sseResponse([
          'data: {"choices":[{"delta":{"content":"你好"}}]}',
          'data: {"choices":[{"delta":{"content":"，已恢复"}}]}',
          'data: [DONE]',
        ]);
      });

      final connector = OpenAiToolConnector(
        http: LlmHttp(client),
        providerName: 'Mevrel',
        viaGateway: true,
        onUnauthorized: () async {
          refreshCalls += 1;
          token = 'fresh-fp-bound-jwt';
        },
        endpoint: () async => (
          url: 'https://api.example.com/n1/chat/completions',
          headers: {
            'Authorization': 'Bearer $token',
            'X-Device-FP': 'fp-123',
            'Content-Type': 'application/json',
          },
          model: 'deepseek-v4.1-flash',
        ),
      );

      final deltas = await connector
          .stream(
            messages: const [
              {'role': 'user', 'content': 'ping'},
            ],
            tools: const [],
            cancel: sdk.AgentCancelToken(),
          )
          .toList();

      expect(refreshCalls, 1);
      expect(client.calls, 2);
      expect(
        client.seenHeaders[0]['Authorization'],
        'Bearer stale-oauth-jwt-no-fp',
      );
      expect(
        client.seenHeaders[1]['Authorization'],
        'Bearer fresh-fp-bound-jwt',
      );
      expect(deltas.map((d) => d.text ?? '').join(), '你好，已恢复');
    });

    test('surfaces 401 without looping if retry still fails', () async {
      var refreshCalls = 0;
      final client = _ScriptedHttpClient((req, call) async {
        return http.StreamedResponse(
          Stream<List<int>>.value(utf8.encode('{"error":"unauthorized"}')),
          401,
        );
      });

      final connector = OpenAiToolConnector(
        http: LlmHttp(client),
        providerName: 'Mevrel',
        onUnauthorized: () async {
          refreshCalls += 1;
        },
        endpoint: () async => (
          url: 'https://api.example.com/n1/chat/completions',
          headers: const {'Authorization': 'Bearer bad'},
          model: 'deepseek-v4.1-flash',
        ),
      );

      await expectLater(
        connector
            .stream(
              messages: const [
                {'role': 'user', 'content': 'ping'},
              ],
              tools: const [],
              cancel: sdk.AgentCancelToken(),
            )
            .toList(),
        throwsA(
          isA<ChatBackendException>().having((e) => e.statusCode, 'status', 401),
        ),
      );
      expect(refreshCalls, 1);
      expect(client.calls, 2);
    });
  });

  group('liveModelId resolution', () {
    const models = <GatewayModel>[
      GatewayModel(
        id: 'auto',
        name: 'Auto',
      ),
      GatewayModel(
        id: 'nano-banana-2',
        name: 'Nano Banana 2',
        isImageGeneration: true,
      ),
      GatewayModel(
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        relativeCost: 0.2,
      ),
      GatewayModel(
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        relativeCost: 1.0,
      ),
    ];

    test('replaces legacy auto or empty model with a real selectable chat model',
        () {
      expect(liveModelId('auto', models, ''), 'deepseek-v4.1-flash');
      expect(liveModelId('', models, ''), 'deepseek-v4.1-flash');
      expect(
        liveModelId('auto', models, 'claude-sonnet-4-6'),
        'claude-sonnet-4-6',
      );
    });

    test('replaces non-chat image model with a selectable chat model', () {
      expect(liveModelId('nano-banana-2', models, ''), 'deepseek-v4.1-flash');
    });
  });
}
