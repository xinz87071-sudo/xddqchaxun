'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {run} = require('./tdc_protocol_runner.cjs');

const input = {iframeUrl: 'https://turing.captcha.gtimg.com/1/template/drag_ele.html',
  screen: '1920*1080', userAgent: 'fixture-UA', initial: [10, 30], target: [100, 30],
  source: `window.TDC={setData(x){this.ft=x.ft},getData(){return encodeURIComponent('fixture+collection/=')},getInfo(){return {info:'fixture-key',tokenid:'fixture-tkid:opaque'}}}`};

test('fixture TDC is executed locally, decoded once and not logged', async () => {
  const result = await run(input);
  assert.equal(result.ok, true);
  assert.equal(result.collect, 'fixture+collection/=');
  assert.equal(result.tlg, result.collect.length);
  assert.equal(result.tkid, 'fixture-tkid');
});
test('unsupported origins and missing TDC API are rejected', async () => {
  await assert.rejects(run({...input, iframeUrl:'https://fixture.invalid/'}));
  await assert.rejects(run({...input, source:'window.fixture=1'}));
});
test('runaway synchronous source has an execution timeout', async () => {
  await assert.rejects(run({...input, source:'while(true){}'}), /timed out/);
});
