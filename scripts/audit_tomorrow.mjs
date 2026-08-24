// audit_tomorrow.mjs — 给明天3条手动覆盖内容过 deai 自检
import fs from 'fs';
import { selfCheckReport } from './deai.mjs';

const files = [
  ['8:00', 'C:/Users/Administrator/WorkBuddy/Claw/outputs/weitoutiao_override_0800.json'],
  ['9:00', 'C:/Users/Administrator/WorkBuddy/Claw/outputs/weitoutiao_override_0900.json'],
  ['12:00', 'C:/Users/Administrator/WorkBuddy/Claw/outputs/weitoutiao_override_1200.json']
];

for (const [time, fp] of files) {
  const o = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const paras = o.body.split('\n\n').filter(s => s.trim());
  const r = selfCheckReport(o.title, paras, 0.7);
  console.log('═══════ ' + time + ' ═══════');
  console.log('标题: ' + o.title);
  console.log('字数: ' + paras.join('').length);
  console.log('分: ' + r.score.toFixed(3) + '  总评: ' + r.summary);
  console.log('L1 banned=' + r.L1.details.bannedWords + ' punct=' + r.L1.details.punctViolation + ' notButTrio=' + r.L1.details.notButTrio + ' struct=' + r.L1.details.structTells);
  console.log('L2 hook=' + r.L2.details.openingHook + ' colloq=' + r.L2.details.colloqUsed + ' punctClean=' + r.L2.details.punctClean);
  console.log('L3 number=' + r.L3.details.hasNumber + ' local=' + r.L3.details.hasLocal + ' view=' + r.L3.details.hasViewpoint);
}
