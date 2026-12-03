import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRecoveredPayment} from '../src/init-recovery.js';
import {readFileSync} from 'node:fs';

const order={id:'11111111-1111-1111-1111-111111111111',amount_kopecks:200000};
const bank='production-terminal';
const payment={PaymentId:'999888777',Amount:200000,Status:'NEW',Success:true};
const state={PaymentId:'999888777',OrderId:order.id,Amount:200000,
 TerminalKey:bank,Status:'NEW',Success:true};

test('CheckOrder result must match one and only one independently verified bank payment',()=>{
 assert.equal(verifyRecoveredPayment([payment],state,order,bank),true);
 for(const candidate of [[],[payment,payment],null])
  assert.equal(verifyRecoveredPayment(candidate,state,order,bank),false);
 for(const candidate of [{PaymentId:'bad'},{Amount:200001},{PaymentId:''}])
  assert.equal(verifyRecoveredPayment([{...payment,...candidate}],state,order,bank),false);
 for(const candidate of [{PaymentId:'bad'},{OrderId:'another-order'},
  {TerminalKey:'wrong'},{Amount:1},{Success:false},{Status:'UNKNOWN'}])
  assert.equal(verifyRecoveredPayment([payment],{...state,...candidate},order,bank),false);
});

test('Init recovery is guarded from running while public payments are disabled',()=>{
 const src=readFileSync(new URL('../src/init-recovery-runner.js',import.meta.url),'utf8');
 assert.match(src,/process\.env\.PAYMENTS_ENABLED==='true'/);
 assert.match(src,/process\.env\.INIT_RECOVERY_ENABLED==='true'/);
 assert.match(src,/recoverMissingPaymentIds/);
 assert.doesNotMatch(src,/initPayment\(/);
});
