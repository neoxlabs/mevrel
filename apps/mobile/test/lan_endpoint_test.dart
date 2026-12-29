/// lan_endpoint_test.dart — 什么地址算局域网 / 什么接口是蜂窝.
///
/// 2026-09-17: 运营商 NAT 的 100.64.0.0/10 与蜂窝接口上的 10.x 地址不能让
/// "手机在局域网里"成立, 否则蜂窝下还会去试同 Wi-Fi 直连。
library;

import 'package:flutter_test/flutter_test.dart';

import 'package:neox_app/core/network/lan_endpoint.dart';

void main() {
  group('isUsableLanIpv4Host', () {
    test('RFC1918 私网段是局域网', () {
      expect(isUsableLanIpv4Host('192.168.1.10'), isTrue);
      expect(isUsableLanIpv4Host('10.0.0.5'), isTrue);
      expect(isUsableLanIpv4Host('172.16.3.4'), isTrue);
      expect(isUsableLanIpv4Host('172.31.255.1'), isTrue);
    });

    test('100.64.0.0/10 (运营商 NAT / Tailscale) 不是局域网', () {
      expect(isUsableLanIpv4Host('100.64.0.1'), isFalse);
      expect(isUsableLanIpv4Host('100.100.1.2'), isFalse);
      expect(isUsableLanIpv4Host('100.127.255.254'), isFalse);
    });

    test('公网 / 环回 / 链路本地 / 组播 不是局域网', () {
      expect(isUsableLanIpv4Host('8.8.8.8'), isFalse);
      expect(isUsableLanIpv4Host('127.0.0.1'), isFalse);
      expect(isUsableLanIpv4Host('169.254.1.1'), isFalse);
      expect(isUsableLanIpv4Host('224.0.0.251'), isFalse);
      expect(isUsableLanIpv4Host('172.32.0.1'), isFalse);
    });
  });

  group('isCellularInterfaceName', () {
    test('iOS / Android 蜂窝接口', () {
      for (final n in [
        'pdp_ip0',
        'pdp_ip1',
        'rmnet_data0',
        'rmnet0',
        'v4-rmnet_data2',
        'ccmni1',
        'seth_lte0',
        'wwan0',
        'clat4',
      ]) {
        expect(isCellularInterfaceName(n), isTrue, reason: n);
      }
    });

    test('Wi-Fi / 有线 / 热点接口不是蜂窝', () {
      for (final n in ['en0', 'en1', 'wlan0', 'eth0', 'bridge100', 'ap0']) {
        expect(isCellularInterfaceName(n), isFalse, reason: n);
      }
    });
  });

  group('isTunnelInterfaceName', () {
    test('VPN / 隧道虚拟网卡识别为隧道接口，不冒充局域网', () {
      for (final n in ['tun0', 'utun3', 'wg0', 'ppp0', 'tailscale0', 'ipsec0']) {
        expect(isTunnelInterfaceName(n), isTrue, reason: n);
      }
    });

    test('物理 Wi-Fi / 有线接口不是隧道接口', () {
      for (final n in ['wlan0', 'en0', 'eth0', 'ap0']) {
        expect(isTunnelInterfaceName(n), isFalse, reason: n);
      }
    });
  });

  group('probeLanEndpointsFastFirst', () {
    test('快者先出且按 RTT 排序，不被死 IP 拖满整个超时', () async {
      const dead = LanEndpoint(host: '172.17.0.1', port: 9000, source: LanEndpointSource.presence);
      const slowOk = LanEndpoint(host: '192.168.1.20', port: 9000, source: LanEndpointSource.cache);
      const fastOk = LanEndpoint(host: '192.168.1.10', port: 9000, source: LanEndpointSource.presence);

      final sw = Stopwatch()..start();
      final res = await probeLanEndpointsFastFirst(
        const [dead, slowOk, fastOk],
        gatherWindow: const Duration(milliseconds: 60),
        probe: (ep) async {
          if (ep.host == '172.17.0.1') {
            await Future<void>.delayed(const Duration(milliseconds: 600));
            return null;
          }
          if (ep.host == '192.168.1.20') {
            await Future<void>.delayed(const Duration(milliseconds: 35));
            return 35;
          }
          await Future<void>.delayed(const Duration(milliseconds: 10));
          return 10;
        },
      );
      sw.stop();

      expect(sw.elapsedMilliseconds, lessThan(400), reason: '不能被 600ms 死 IP 拖住');
      expect(res.reachable.map((e) => e.endpoint.host).toList(), ['192.168.1.10', '192.168.1.20']);
      expect(res.ordered.first.host, '192.168.1.10');
      expect(res.ordered[1].host, '192.168.1.20');
      expect(res.ordered.last.host, '172.17.0.1');
    });

    test('全部不可达时返回空 reachable 并保留原序', () async {
      const a = LanEndpoint(host: '192.168.1.2', port: 9000, source: LanEndpointSource.presence);
      const b = LanEndpoint(host: '10.0.0.2', port: 9000, source: LanEndpointSource.cache);
      final res = await probeLanEndpointsFastFirst(
        const [a, b],
        probe: (_) async => null,
      );
      expect(res.reachable, isEmpty);
      expect(res.ordered, [a, b]);
    });
  });
}
