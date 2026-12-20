# LawSoft

Case, hearing and client management for law firms, built from the "Law firm platform architecture blueprint".
The code is a generic engine. Fields, stages, roles, templates, reminders, reports and what clients see are rows in the database.

## Run it

Needs Node 20 or later. Nothing else to install: a private Postgres starts with it.

```bash
npm install
npm run dev
```

Open http://localhost:3000. The first run creates an invented firm with 20 cases. Every demo login uses the password `lawsoft-demo-1`:

| Email | Sees |
| --- | --- |
| admin@raohegde.test | Everything, plus people, fees and the audit log |
| lawyer@raohegde.test | Cases assigned to them |
| junior@raohegde.test | Assigned cases, without fees |
| clerk@raohegde.test | All cases, without fees |
| client@raohegde.test | The client portal, own cases only |
| admin@mysuruchambers.test | A second firm, to show that firms are kept apart |

Staff also need a one-time code. Locally it appears on the sign-in screen, and emails are written to `.data/outbox` instead of being sent.
Delete `.data` to start again.

## Change a firm's setup without code

```bash
npm run config -- set rao-hegde field_definitions case.police_station '{label: Police station, type: text}'
```

The field is on the form at once. Add `--check` to test without publishing. `history`, `rollback`, `staging` and `apply <file>` are there too; run `npm run config` for help.
Each publish is checked against saved records, kept as a version and written to the audit log.

The shared law-firm pack is in `packs/law-firm`: one YAML file per configuration table, and Word templates you can edit in Word. Publish changes with `npm run migrate`. Firms whose data would break stay on their old version, and the command says why.

## Where things are

| Path | What |
| --- | --- |
| `server/schema.sql` | Tables and row-level security |
| `server/engine` | Configuration, permissions, records, rules, reports, documents |
| `server/app.ts`, `server/jobs.ts` | API, and reminders, notifications, indexes and backups |
| `web` | Firm app and client portal, both drawn from configuration |
| `tests/gates.test.ts` | The blueprint's phase gates and security promises |

```bash
npm test
```

## Set up a real firm

```bash
npm run firm -- create my-firm "My Firm" admin@example.com "Admin Name"
```

`npm run firm -- export` and `restore` move a firm's data. Exports and daily backups hold the database rows; copy `DATA_DIR/files` separately for uploaded files.

## Before real client data goes in

- Put it on a managed Postgres such as Supabase (`DATABASE_URL`), set the values in `.env.example`, and send real email through `SMTP_URL`. `render.yaml` is an untested starting point.
- Have an advocate approve the wording of the five starter templates, and a Kannada speaker check the labels.
- Get advice on the Digital Personal Data Protection Act, and an independent security review.

## Where this differs from the blueprint

- **Logins and files** are built in rather than using Supabase Auth and Storage, so it runs with no accounts. Files sit in a private folder; `server/storage.ts` is the one place to change that.
- **The job queue** is a small Postgres table rather than pg-boss.
- **PDFs** are laid out directly from the Word file. Text, headings and simple tables work; images and complex layouts do not, so use the Word output for those.
- **SMS and WhatsApp** are not included. Each would be one more entry in `channels` in `server/notify.ts`.
- **There is no configuration screen**, as the blueprint advises for now.
