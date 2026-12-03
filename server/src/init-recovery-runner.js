import pg from 'pg';
import {recoverMissingPaymentIds} from './init-recovery.js';

// Standalone scheduled worker. Neither API requests nor timer restarts
// should create a new T-Bank /Init operation.
if(process.argv.includes('--once')&&
   process.env.PAYMENTS_ENABLED==='true'&&
   process.env.INIT_RECOVERY_ENABLED==='true'){
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2});
 try{
  const outcomes=await recoverMissingPaymentIds({
   pool,
   terminalKey:process.env.TBANK_TERMINAL_KEY,
   password:process.env.TBANK_PASSWORD,
   endpoint:process.env.TBANK_API_URL||'https://securepay.tinkoff.ru/v2'
  });
  const stats={checked:outcomes.length,
   linked:outcomes.filter(x=>x.result==='linked_pending').length,
   paid:outcomes.filter(x=>x.result==='paid').length,
   cancelled:outcomes.filter(x=>x.result==='cancelled').length,
   manual:outcomes.filter(x=>!['linked_pending','paid','cancelled'].includes(x.result)).length
  };
  console.log('Payment Init recovery results:',JSON.stringify(stats));
 }finally{await pool.end()}
}else{
 console.error('Init recovery disabled. Requires --once, PAYMENTS_ENABLED=true, INIT_RECOVERY_ENABLED=true');
 process.exitCode=2;
}
