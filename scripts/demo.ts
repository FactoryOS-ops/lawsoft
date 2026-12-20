// Invented demo data: 20 cases for one firm, and a second firm used to prove that firms are kept apart.
import { hashPassword } from '../server/auth.ts';
import { asSystem, asUser, type Row } from '../server/db.ts';
import type { Ctx } from '../server/engine/access.ts';
import { loadConfig } from '../server/engine/config.ts';
import { create, transition, update } from '../server/engine/records.ts';
import { generate } from '../server/engine/documents.ts';
import { addDays, localDate } from '../server/engine/values.ts';
import { createFirm } from '../server/firms.ts';

export const DEMO_PASSWORD = 'lawsoft-demo-1';

export async function addPerson(tenant: string, email: string, name: string, role: string, clientRecord: string | null = null) {
  const hash = await hashPassword(DEMO_PASSWORD);
  return asSystem(async q => {
    const { rows: [u] } = await q.query('insert into users (email, name, password_hash) values ($1,$2,$3) on conflict (email) do update set name = excluded.name returning id', [email, name, hash]);
    await q.query('insert into user_roles (user_id, tenant_id, role, client_record_id) values ($1,$2,$3,$4)', [u.id, tenant, role, clientRecord]);
    return u.id as string;
  });
}
/** Act as one person, through the same engine and the same row-level security as the API. */
export const as = <T>(tenant: string, user: string, roles: string[], fn: (c: Ctx) => Promise<T>, clientId: string | null = null) =>
  asUser({ tenantId: tenant, userId: user, audience: clientId ? 'client' : 'staff', clientId }, async q => {
    const { cfg, tenant: t } = await loadConfig(q, tenant);
    return fn({ q, cfg, tenant: t, tenantId: tenant, userId: user, audience: clientId ? 'client' : 'staff', clientId, roles, userName: '', lang: 'en', env: { today: localDate(cfg.timezone), me: user } });
  });

const CLIENTS: [string, string, string, number, string, string][] = [
  ['Ananya Murthy', 'K. Murthy', '98450 55501', 41, 'School teacher', '14, 3rd Cross, Malleshwaram, Bengaluru 560003'],
  ['Farhan Qureshi', 'Salim Qureshi', '98450 55502', 36, 'Shop owner', '7, Mosque Road, Frazer Town, Bengaluru 560005'],
  ['Lakshmi Naidu', 'R. Naidu', '98450 55503', 63, 'Retired', '221, 11th Main, Jayanagar, Bengaluru 560041'],
  ['Deccan Looms Pvt Ltd', '', '98450 55504', 0, '', 'Plot 9, Peenya Industrial Area, Bengaluru 560058'],
  ['Joseph Pinto', 'Alwyn Pinto', '98450 55505', 52, 'Contractor', '18, Wheeler Road, Cooke Town, Bengaluru 560005'],
  ['Savitha Gowda', 'Nagaraj Gowda', '98450 55506', 34, 'Nurse', '5, 8th Main, Vijayanagar, Bengaluru 560040'],
  ['Harish Shenoy', 'M. Shenoy', '98450 55507', 47, 'Accountant', '30, 2nd Stage, Indiranagar, Bengaluru 560038'],
  ['Greenleaf Farms LLP', '', '98450 55508', 0, '', 'Survey No. 44, Devanahalli, Bengaluru Rural 562110'],
];
// client, opposite party, type, court, stage, side, days to next hearing, agreed fee, part paid, lawyer, summary
const CASES: [number, string, string, string, string, string, number | null, number, number, 0 | 1, string][] = [
  [0, 'Skyline Homes Pvt Ltd', 'consumer', 'consumer_commission', 'evidence', 'petitioner', 0, 60000, 40000, 0, 'Flat handed over 26 months late. Claim for refund of interest and compensation.'],
  [0, 'Prakash Murthy', 'property', 'city_civil', 'notice', 'petitioner', 6, 90000, 30000, 0, 'Partition of the family house at Malleshwaram.'],
  [1, 'Crestline Properties', 'civil', 'city_civil', 'arguments', 'respondent', 1, 75000, 75000, 0, 'Eviction suit over the Mosque Road shop. Tenancy since 2009.'],
  [1, 'State of Karnataka', 'criminal', 'magistrate', 'notice', 'respondent', 3, 50000, 20000, 1, 'Cheque dishonour complaint. Client says the cheque was a security.'],
  [2, 'Bruhat Layout Association', 'property', 'city_civil', 'evidence', 'petitioner', 0, 80000, 50000, 0, 'Encroachment on the setback of the Jayanagar house.'],
  [2, 'Venkat Naidu', 'property', 'karnataka_hc', 'arguments', 'respondent', 11, 150000, 100000, 0, 'Appeal against the decree upholding the 2018 will.'],
  [3, 'Arvind Textile Agencies', 'civil', 'city_civil', 'notice', 'petitioner', 2, 120000, 60000, 1, 'Recovery of unpaid invoices for March to July.'],
  [3, 'Peenya Power Supplies', 'consumer', 'consumer_commission', 'filing', 'petitioner', null, 45000, 10000, 1, 'Defective voltage stabiliser damaged two looms.'],
  [3, 'M. Basavaraj', 'civil', 'city_civil', 'evidence', 'respondent', 4, 70000, 35000, 0, 'Former manager claims unpaid commission.'],
  [4, 'Shanthi Constructions', 'civil', 'rural_civil', 'arguments', 'petitioner', 5, 95000, 95000, 1, 'Final bill withheld on the Hoskote warehouse.'],
  [4, 'State of Karnataka', 'criminal', 'magistrate', 'evidence', 'respondent', 8, 65000, 25000, 1, 'Complaint by a neighbour over a site boundary.'],
  [4, 'Rohan Pinto', 'family', 'family_court', 'enquiry', 'petitioner', null, 0, 0, 0, 'Wants advice on maintenance and a family settlement.'],
  [5, 'Kiran Gowda', 'family', 'family_court', 'evidence', 'petitioner', 0, 55000, 30000, 1, 'Petition for divorce and custody of one child, aged six.'],
  [5, 'Lifeline Insurance', 'consumer', 'consumer_commission', 'judgment', 'petitioner', 7, 40000, 40000, 1, 'Health claim rejected for non-disclosure.'],
  [6, 'Coastal Finance Ltd', 'civil', 'karnataka_hc', 'notice', 'respondent', 14, 110000, 40000, 0, 'Writ against attachment of a joint account.'],
  [6, 'Nova Motors', 'consumer', 'consumer_commission', 'disposed', 'petitioner', null, 30000, 30000, 1, 'Replacement of a defective gearbox.'],
  [6, 'Sudhir Shenoy', 'property', 'city_civil', 'filing', 'petitioner', null, 85000, 20000, 0, 'Declaration of title to the Udupi ancestral land.'],
  [7, 'Devanahalli Town Panchayat', 'property', 'rural_civil', 'evidence', 'petitioner', 9, 130000, 65000, 0, 'Challenge to the revised land classification.'],
  [7, 'Surya Agro Traders', 'civil', 'rural_civil', 'notice', 'petitioner', 13, 60000, 15000, 1, 'Advance paid for seed that was never delivered.'],
  [7, 'Manjunath Reddy', 'property', 'rural_civil', 'disposed', 'respondent', null, 70000, 70000, 0, 'Boundary suit on the northern edge of the farm.'],
];
const PATH = ['enquiry', 'filing', 'notice', 'evidence', 'arguments', 'judgment', 'disposed'];

export async function seedDemo() {
  if ((await asSystem(q => q.query('select 1 from tenants limit 1'))).rowCount) return null;
  console.log('Creating the demo firm...');
  const t = await createFirm({ slug: 'rao-hegde', name: 'Rao & Hegde Associates', pack: 'law-firm', settings: { firm_city: 'Bengaluru', firm_address: '2nd Floor, 48 Cubbon Road, Bengaluru 560001' } });
  const admin = await addPerson(t, 'admin@raohegde.test', 'Meera Rao', 'admin');
  await asSystem(q => q.query(`insert into user_roles (user_id, tenant_id, role) values ($1,$2,'lawyer')`, [admin, t]));
  const lawyers = [await addPerson(t, 'lawyer@raohegde.test', 'Vikram Hegde', 'lawyer'), await addPerson(t, 'lawyer2@raohegde.test', 'Nisha Thomas', 'lawyer')];
  const junior = await addPerson(t, 'junior@raohegde.test', 'Arjun Kulkarni', 'junior'), clerk = await addPerson(t, 'clerk@raohegde.test', 'Suresh Babu', 'clerk');

  const today = localDate('Asia/Kolkata'), clients: string[] = [], cases: string[] = [];
  await as(t, admin, ['admin'], async c => {
    for (const [name, guardian, phone, age, job, address] of CLIENTS) clients.push(await create(c, 'client', { name, phone, address, email: `${name.split(' ')[0].toLowerCase()}@example.test`,
      ...(age ? { guardian_name: guardian, age, occupation: job } : { client_type: 'company' }) }));
  });
  let receipt = 100;
  for (const [i, [cl, opp, type, court, stage, side, days, fee, paid, who, summary]] of CASES.entries()) await as(t, admin, ['admin'], async c => {
    const at = PATH.indexOf(stage), next = days === null ? null : addDays(today, days), prefix = { consumer: 'C.C.', criminal: 'C.C.', family: 'M.C.', property: 'O.S.', civil: 'O.S.' }[type];
    const id = await create(c, 'case', { client: clients[cl], opposite_party: opp, case_type: type, court, our_side: side, assigned_lawyer: lawyers[who], junior_lawyer: i % 3 === 0 ? junior : null, fee_agreed: fee || null, summary });
    cases.push(id);
    for (let s = 1; s <= at; s++) await transition(c, 'case', id, PATH[s], PATH[s] === 'notice' ? { case_number: `${prefix} ${1200 + i * 37}/${today.slice(0, 4)}`, filing_date: addDays(today, -150 + i * 4), next_hearing_date: next ?? addDays(today, -20), court_hall: String(3 + i % 9), judge: ['R. Deshpande', 'S. Fernandes', 'A. Patil'][i % 3] }
      : PATH[s] === 'disposed' ? { outcome: i % 2 ? 'won' : 'settled', disposal_date: addDays(today, -12) } : {});
    if (at >= 3) { const h = await create(c, 'hearing', { case: id, date: addDays(today, -28 - i), purpose: 'first_hearing', court, court_hall: String(3 + i % 9) }); await transition(c, 'hearing', h, 'heard'); }
    if (next) await create(c, 'hearing', { case: id, date: next, time: ['10:30', '11:15', '14:30', '15:00'][i % 4], purpose: { notice: 'written_statement', evidence: 'evidence', arguments: 'arguments', judgment: 'judgment' }[stage], court, court_hall: String(3 + i % 9), item_number: days === 0 ? String(8 + i * 3) : null });
    if (paid) await create(c, 'payment', { case: id, amount: paid, date: addDays(today, -40 + i * 2), mode: ['upi', 'bank', 'cheque'][i % 3], receipt_no: `R-${++receipt}` });
  });
  await as(t, lawyers[0], ['lawyer'], async c => {
    const past = await create(c, 'hearing', { case: cases[0], date: addDays(today, -9), purpose: 'evidence', court: 'consumer_commission', court_hall: '3' });
    await create(c, 'hearing_note', { hearing: past, note: 'Our evidence affidavit taken on record. Builder sought time to file objections; opposed. They are likely to push for settlement.', visible_to_client: true, client_update: 'Your evidence was accepted by the Commission. The builder asked for more time. The next hearing is for their objections, and you do not need to attend.' });
    await transition(c, 'hearing', past, 'heard');
    await create(c, 'hearing', { case: cases[8], date: addDays(today, -3), purpose: 'evidence', court: 'city_civil', court_hall: '6' });
    await create(c, 'task', { title: 'File reply to objections', case: cases[0], assigned_to: junior, due_date: addDays(today, 2), priority: 'high' });
    await create(c, 'task', { title: 'Collect certified copy of the decree', case: cases[5], assigned_to: clerk, due_date: addDays(today, -2), priority: 'high' });
    await create(c, 'task', { title: 'Prepare questions for cross-examination', case: cases[4], due_date: today });
    await create(c, 'task', { title: 'Call client about the settlement offer', case: cases[2], due_date: addDays(today, 1) });
  });
  await as(t, lawyers[1], ['lawyer'], async c => { await create(c, 'task', { title: 'Draft custody schedule', case: cases[12], due_date: addDays(today, 3) }); });
  await as(t, admin, ['admin'], async c => {
    await create(c, 'task', { title: 'Review engagement letters for new clients', due_date: addDays(today, 4) });
    const d = await generate(c, 'vakalatnama', cases[0], 'pdf');
    await update(c, 'document', d.record_id, { shared_with_client: true });
    await generate(c, 'affidavit', cases[4], 'docx');
  });
  await addPerson(t, 'client@raohegde.test', 'Ananya Murthy', 'client', clients[0]);

  const other = await createFirm({ slug: 'mysuru-chambers', name: 'Mysuru Legal Chambers', pack: 'law-firm', settings: { firm_city: 'Mysuru' } });
  const boss = await addPerson(other, 'admin@mysuruchambers.test', 'Kavya Urs', 'admin');
  await as(other, boss, ['admin'], async c => { const cl = await create(c, 'client', { name: 'Ravi Kumar', phone: '98450 55590' }); await create(c, 'case', { client: cl, opposite_party: 'City Corporation', case_type: 'civil' }); });
  // Old events should not flood people with messages the first time the worker starts.
  await asSystem(async (q) => { await q.query(`update jobs set status = 'done' where kind = 'notify'`); });
  return { t, admin, lawyers, junior, clerk, clients, cases, other, boss } as Row;
}
