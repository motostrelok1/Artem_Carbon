import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

// In VDS the live server tests are in /opt/artems-carbon/server/test,
// while static admin/config/scripts sources live in /opt/artems-carbon/repo.
// In CI they all live together in a normal repository checkout.
const sourcePath=path=>{
 if(!path.startsWith('../../'))return new URL(path,import.meta.url);
 const relative=path.slice(6);
 const repository=new URL('../../repo/'+relative,import.meta.url);
 return existsSync(repository)?repository:new URL(path,import.meta.url);
};
const read=path=>readFileSync(sourcePath(path),'utf8');

test('unpaid report is admin-authenticated and exposes pending reservations safely',()=>{
 const api=read('../src/app.js');
 const html=read('../../admin/index.html');
 const js=read('../../admin/admin.js');
 assert.match(api,/app\.get\('\/api\/admin\/unpaid-orders',adminAuth/);
 assert.match(api,/status IN \('pending','cancelled'\)/);
 assert.match(api,/reservation_expires_at/);
 assert.match(api,/payment_recovery_audit/);
 assert.match(api,/lesson_reservation_release_audit/);
 assert.match(api,/Cache-Control','private, no-store'/);
 assert.match(html,/id="analyticsUnpaidTab"/);
 assert.match(html,/id="analyticsUnpaid"[^>]*role="tabpanel"/);
 assert.match(html,/id="unpaidRows"/);
 assert.match(html,/Банковский статус/);
 assert.match(js,/async function loadUnpaidOrders\(\)/);
 assert.match(js,/\/api\/admin\/unpaid-orders\?status=/);
 assert.match(js,/cell\(tr,held\.length\?held\.join/);
 assert.match(js,/textContent='Требуется сверка с Т-Банком/);
 assert.doesNotMatch(js,/innerHTML\s*=/,'Never inject customer data as HTML');
});

test('nightly backup uses PostgreSQL isolated restore, checksum and <=72h retention',()=>{
 const backup=read('../../scripts/backup-production-verified.sh');
 const unit=read('../../config/systemd/artems-carbon-backup.service');
 const timer=read('../../config/systemd/artems-carbon-backup.timer');
 const deploy=read('../../scripts/deploy-full-vds.sh');
 const result=spawnSync('bash',['-n',sourcePath('../../scripts/backup-production-verified.sh').pathname]);
 assert.equal(result.status,0,result.stderr.toString());
 assert.match(backup,/id -un.*postgres/);
 assert.match(backup,/flock -n 9/);
 assert.match(backup,/pg_dump --format=custom/);
 assert.match(backup,/pg_restore --exit-on-error/);
 assert.match(backup,/createdb --template=template0/);
 assert.match(backup,/dropdb --if-exists/);
 assert.match(backup,/sha256sum -c/);
 assert.match(backup,/-mmin \+4320/);
 assert.doesNotMatch(backup,/github\.com|git push|scp /i);
 assert.match(unit,/^User=postgres$/m);
 assert.match(unit,/ProtectSystem=strict/);
 assert.match(unit,/ReadWritePaths=\/var\/backups\/artems-carbon/);
 assert.match(timer,/OnCalendar=\*-\*-\* 03:30:00/);
 assert.match(timer,/Persistent=true/);
 assert.match(deploy,/systemctl enable --now artems-carbon-backup\.timer/);
 assert.match(deploy,/systemctl start artems-carbon-backup\.service/);
 assert.match(deploy,/BACKUP_BOOTSTRAP_MARKER=.*verified-backup-bootstrap-20261203-attempted/);
});
