import { describe, it, expect } from 'vitest';
import { RequestOutputMeter, reportsCacheRead } from '../requestOutputMeter.js';
const delta = (d: object) => ({ choices: [{ delta: d }], id: 'chatcmpl-public123' });
const done = (n?: number, cached?: number, extra: object = {}) => ({
  choices: [{delta:{}, finish_reason:'stop'}], id:'chatcmpl-public123',
  ...(n == null ? {} : {usage:{completion_tokens:n,...(cached == null?{}:{prompt_tokens_details:{cached_tokens:cached}}),...extra}}),
});
describe('per-inference observed output rate', () => {
  it('uses only actual generation span; prompt time, cached tokens, stop flush, and tool execution are not denominators', () => {
    const m=new RequestOutputMeter();
    m.observe(delta({role:'assistant'}),0,5000); m.observe(delta({reasoning_content:'r'}),1000,6000);
    m.observe(delta({content:'a'}),1150,6150); m.observe(delta({tool_calls:[{function:{arguments:'{}'}}]}),1400,6400);
    m.observe(done(80,28300,{completion_tokens_details:{reasoning_tokens:35}}),5000,10000);
    expect(m.snapshot(80)).toEqual({completedAt:10000,responseId:'chatcmpl-public123',cacheReadReported:true,
      requestSpeed:{elapsedMs:400,tokensPerSecond:200,outputTokens:80,includesReasoning:true}});
  });
  it('separates a true zero from absent cache usage and ignores a heartbeat or empty tool delta', () => {
    expect(reportsCacheRead({prompt_cache_hit_tokens:0})).toBe(true);expect(reportsCacheRead({cache_read_input_tokens:0})).toBe(true);
    expect(reportsCacheRead({prompt_cache_miss_tokens:200})).toBe(false); expect(reportsCacheRead({prompt_cache_hit_tokens:-2})).toBe(false);
    const m=new RequestOutputMeter();m.observe(delta({content:'x'}),1,10);m.observe(delta({tool_calls:[{id:'id'}]}),400,400);
    m.observe(done(3),500,500);expect(m.snapshot(3).requestSpeed).toBeUndefined();expect(m.snapshot(3).cacheReadReported).toBe(false);
  });
  it('requires actual terminal + provider output; zero windows, held/backfilled counts, synthetic stops and hidden-only reasoning are not speeds', () => {
    for(const why of ['missing-stop','missing-count','single','instant','retry','synthetic','hidden','estimated','count-mismatch','clock-backwards']){
      const m=new RequestOutputMeter();
      m.observe(delta({content:'a'}),10,100);
      if(why!=='single')m.observe(delta({content:'b'}),why==='instant'?10:why==='clock-backwards'?8:30,120);
      if(why==='retry')m.invalidate();
      if(why!=='missing-stop')m.observe({...done(why==='missing-count'?undefined:5,0,why==='hidden'?{completion_tokens_details:{reasoning_tokens:4}}:{}),
        ...(why==='synthetic'?{requestMeterSyntheticStop:true}:{}),...(why==='estimated'?{usageEstimated:true}:{})},40,130);
      expect(m.snapshot(why==='count-mismatch'?17:5).requestSpeed,why).toBeUndefined();
    }
  });
  it('marks a real transport close even without a choice finish or meter, but does not invent speed', () => {
    const meter = new RequestOutputMeter(); meter.observe(delta({content:'a'}),0,100);
    meter.observe({...delta({content:'b'}),usage:{completion_tokens:12}},500,600);
    meter.close(650);
    expect(meter.snapshot(12)).toEqual({ responseId:'chatcmpl-public123', completedAt:650, cacheReadReported:false });
  });
  it('handles usage-only tail after stop; a new/auxiliary request cannot inherit counts, timing or response IDs',()=>{
    const a=new RequestOutputMeter(),b=new RequestOutputMeter();
    a.observe(delta({content:'x'}),0,100);a.observe(delta({content:'y'}),200,300);a.observe(done(),300,400);
    a.observe({choices:[],usage:{completion_tokens:30,prompt_cache_hit_tokens:0}},700,800);
    expect(a.snapshot(30).requestSpeed?.tokensPerSecond).toBe(150);expect(a.snapshot(30).completedAt).toBe(400);
    b.observe({id:'secret-should-not-leak',choices:[{delta:{content:'z'}}]},1000,1000);
    b.observe({choices:[{delta:{},finish_reason:'stop'}]},1100,1100);
    expect(b.snapshot()).toEqual({cacheReadReported:false,completedAt:1100});
  });
});
