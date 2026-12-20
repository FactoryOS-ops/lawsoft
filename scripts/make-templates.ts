// Writes the starter Word templates. Run once; after that, edit the .docx files in Word.
// Line marks: "# " title, "> " right aligned, "~ " centred, "**x**" bold, blank line = space.
import { AlignmentType, Document, Packer, Paragraph, TextRun } from 'docx';
import { existsSync, writeFileSync } from 'node:fs';

const T: Record<string, string> = {
vakalatnama: `~ **IN THE {{case.court}}**
~ {{case.case_number}}

**{{client.name}}** and **{{case.opposite_party}}**

# VAKALATNAMA

I, **{{client.name}}**, son/daughter/spouse of {{client.guardian_name}}, aged {{client.age}} years, residing at {{client.address}}, being the {{case.our_side}} in the above matter, do hereby appoint and authorise **{{case.assigned_lawyer}}**, Advocate, of {{firm.name}}, {{firm.address}}, to appear, act and plead for me in the above matter.

I authorise the said Advocate to sign and file pleadings, applications and affidavits; to produce and receive documents; to engage another Advocate where necessary; and to do all lawful acts needed for the conduct of the matter.

I agree to ratify the acts done by the said Advocate under this authority.

Place: {{firm.city}}
Date: {{today}}


> Signature of client
> {{client.name}}

Accepted

{{case.assigned_lawyer}}
Advocate`,
indemnity_bond: `# INDEMNITY BOND

This bond is made at {{firm.city}} on {{today}} by **{{client.name}}**, son/daughter/spouse of {{client.guardian_name}}, aged {{client.age}} years, occupation {{client.occupation}}, residing at {{client.address}} (the "Executant").

The Executant is the {{case.our_side}} in {{case.case_number}} before the {{case.court}}, in which **{{case.opposite_party}}** is the opposite party.

The Executant undertakes to indemnify and keep indemnified the person in whose favour this bond is given against any loss, claim, cost or expense arising from any statement in this bond being found incorrect.

This bond binds the Executant and the Executant's heirs, executors and legal representatives.


> Executant
> {{client.name}}

Witnesses

1. Name and address: ____________________

2. Name and address: ____________________`,
affidavit: `~ **IN THE {{case.court}}**
~ {{case.case_number}}

**{{client.name}}** and **{{case.opposite_party}}**

# VERIFYING AFFIDAVIT

I, **{{client.name}}**, son/daughter/spouse of {{client.guardian_name}}, aged {{client.age}} years, occupation {{client.occupation}}, residing at {{client.address}}, do hereby solemnly affirm and state as follows:

1. I am the {{case.our_side}} in the above matter and I know the facts of the case.

2. I have read the accompanying pleading, or it has been read and explained to me, and its contents are true to my knowledge, information and belief.

3. The documents produced are true copies of their originals.

I affirm that this is my name and signature and that the contents of this affidavit are true.

Place: {{firm.city}}
Date: {{today}}


> Deponent
> {{client.name}}

Identified by me

{{case.assigned_lawyer}}
Advocate`,
engagement: `**{{firm.name}}**
{{firm.address}}

{{today}}

{{client.name}}
{{client.address}}

**Subject: Engagement in your matter against {{case.opposite_party}}**

Dear {{client.name}},

Thank you for instructing {{firm.name}}. This letter records what we have agreed.

**Matter.** {{case.case_type}} matter against {{case.opposite_party}}, before the {{case.court}}.

**Your lawyer.** {{case.assigned_lawyer}} will lead the matter.

**Fee.** The agreed professional fee is {{case.fee_agreed}}. Court fees and out-of-pocket costs are separate.

**Updates.** You can follow hearing dates, shared documents and payments in the client portal.

Please sign and return a copy of this letter to confirm.

Yours sincerely,


{{case.assigned_lawyer}}
{{firm.name}}`,
receipt: `~ **{{firm.name}}**
~ {{firm.address}}

# RECEIPT

Receipt number: **{{payment.receipt_no}}**
Date: {{payment.date}}

Received with thanks from **{{client.name}}** the sum of **{{payment.amount}}** by {{payment.mode}}, towards professional fees in the matter against {{case.opposite_party}} ({{case.case_number}}).


> For {{firm.name}}`,
};
for (const [name, text] of Object.entries(T)) {
  const path = new URL(`../packs/law-firm/templates/${name}.docx`, import.meta.url);
  if (existsSync(path) && !process.argv.includes('--force')) { console.log(`kept ${name}.docx (use --force to replace it)`); continue; }
  const lines = text.split('\n');
  const children = lines.map((line, i) => {
    const mark = /^([#>~]) /.exec(line)?.[1], body = mark ? line.slice(2) : line, title = mark === '#';
    const next = lines[i + 1] ?? '';
    return new Paragraph({
      alignment: title || mark === '~' ? AlignmentType.CENTER : mark === '>' ? AlignmentType.RIGHT : body.length > 120 ? AlignmentType.JUSTIFIED : AlignmentType.LEFT,
      spacing: { after: body && next ? 40 : 60, before: title ? 120 : 0, line: 300 },
      children: body.split(/(\*\*.+?\*\*)/).filter(Boolean).map(s => { const b = s.startsWith('**'); return new TextRun({ text: b ? s.slice(2, -2) : s, bold: b || title, size: title ? 30 : 23, font: 'Noto Serif' }); }),
    });
  });
  writeFileSync(path, await Packer.toBuffer(new Document({ creator: 'LawSoft', title: name, sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } } }, children }] })));
  console.log(`wrote ${name}.docx`);
}
