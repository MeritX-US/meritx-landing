# MeritX private pilot (`pilot/`)

A **separate, invite-only** app for exactly one real case (1 employee, 1 partner lawyer,
1 enterprise contact, 1+ MeritX admins; total capped by `PILOT_MAX_ACCOUNTS`. This pilot uses **5**:
employee, lawyer, enterprise and 2 admins. The code default when unset is 4, so a 5-account allowlist refuses to start
unless `PILOT_MAX_ACCOUNTS=5` is set explicitly). It shares **no code, config, keys, storage or
deployment** with the public demo in `app/` and the landing site. The public demo is unchanged.

> This repository is public. Nothing private lives here: account emails, names, password
> hashes, questionnaire prompts, client names and case details are loaded only from env
> vars or untracked files (e.g. `/workspace/secrets/`, the host's secret store).

## Status (stacked PRs)

| PR | Scope | Real data allowed? |
|---|---|---|
| PR1 | allowlist login (account cap configurable via `PILOT_MAX_ACCOUNTS`; **5** for this pilot), server-side RBAC on every route, noindex, `LAWYER_APPROVED_PUBLISH` flag, separate deploy config, consent gate, access-log stub | No (plaintext storage) |
| **PR2 (stacked on PR1)** | App-level encryption at rest (AES-256-GCM, key from env) for state, files and access log; short-lived signed download URLs bound to the session; paid AI provider path (`gemini`/`openai`/`anthropic`, default `none`, inline-only, gated by `AI_PAID_TIER_VERIFIED`); `docs/AI_VENDOR_VERIFICATION.md` | Only after vendor terms verified (checklist) + lawyer-approved consent + deployment approved |
| **PR3 (stacked on PR2)** | Hash-chained access log with an off-disk anchor (stdout line per append -> Render logs; optional daily anchor email, off by default), verify against an anchor, damaged lines marked `corrupted_or_tampered`; `destroy-case` script (dry run by default, runs from compiled JS in the production image, mandatory snapshot + AI-vendor-retention confirmations); `docs/AI_VENDOR_TERMS_CHECKLIST.md` | Same as PR2 |

## Run locally (synthetic data only)

### Optional lawyer case directory

For a firm operating separate case workspaces, set `PILOT_WORKSPACES_FILE` to a private JSON
file outside the repo and static directories. Example with synthetic values:

```json
[{"lawyerId":"lawyer","label":"Matter B","origin":"https://case-b.example.test"}]
```

Use the local lawyer account ID and neutral case labels. Each link opens a separately
provisioned workspace on a distinct hostname, with its own allowlist, disk, encryption and
signing keys. The destination authenticates the lawyer independently. Update the file and
restart to change the directory. This first increment requires manual case provisioning.

```bash
cd pilot
npm ci
npm test                       # 126 tests: config, auth, per-role RBAC, flag, noindex/CORS, encryption, signed URLs, AI, access-log chain/anchor, destroy-case, anchor email
cp .env.example .env           # fill with SYNTHETIC values
printf '%s' 'a-long-test-password' | npm run --silent hash-password   # -> scrypt$...
npm run dev                    # reads ./.env (node --env-file); http://localhost:3101
```

The server **refuses to start** unless `PRIVATE_MODE=true`, the allowlist has exactly one
employee/lawyer/enterprise and ≥1 admin within `PILOT_MAX_ACCOUNTS`, and `SESSION_SECRET` is ≥ 32 bytes.

## Roles (enforced server-side; see `src/views.ts`, `src/app.ts`)

| | employee | lawyer | enterprise | admin (MeritX ops) |
|---|---|---|---|---|
| Case status | ✅ | ✅ edit | ✅ **only this** | ✅ |
| Own questionnaire / uploads | ✅ own only (after consent) | ✅ all | ❌ | ❌ |
| Visa type | ❌ hidden | ✅ sets it | ❌ | ❌ |
| Eligibility assessment | only if `LAWYER_APPROVED_PUBLISH=true` **and** lawyer approved; shown under lawyer's name | ✅ edit/approve/revoke | ❌ | ❌ |
| Lawyer to-dos | only published ones | ✅ create/publish | ❌ | ❌ |
| Access log | ❌ | ✅ | ❌ | ✅ |
| Account list (read-only: id, name, role, enabled only; changes = env + redeploy) | ❌ | ❌ | ❌ | ✅ |
| Any employee material / questionnaire / assessment | own only | ✅ | ❌ | ❌ **never** |

Every `/api/*` route requires a session (deny by default, unknown routes 401/404), then a
per-route role gate, then role-scoped projections so a handler can't leak fields.
There is no sign-up route. Login failures are generic, rate-limited per IP+email.

## How a case flows

1. **Invited, not signed up.** There is no sign-up route. The allowlist is read from env at
   startup: exactly one employee, one lawyer, one enterprise contact, one or more MeritX admins.
   Changing it means changing env and redeploying.
2. **Employee signs consent, then fills the questionnaire and uploads.** Before consent, the
   questionnaire and upload routes refuse (412). The consent document itself lives outside this
   system — see `docs/LAUNCH_GATES.md`. File type is decided by magic bytes, never the client's
   MIME; uploads are encrypted in memory before they touch disk.
3. **Lawyer reviews.** Sees all materials, the questionnaire and each file's owner; sets the visa
   type; writes the assessment. The assessment starts **lawyer-only**.
4. **AI drafts for the lawyer only.** The lawyer picks which materials go to the vendor. The result
   is an unapproved draft (`approval: null`) that the employee cannot see. The disclosure is logged
   the moment the vendor returns, before the draft is saved.
5. **Two gates make an assessment visible to the employee**: the lawyer approves it **and**
   `LAWYER_APPROVED_PUBLISH` is on. It is then shown under the lawyer's name, labelled as the
   attorney's assessment rather than an automated determination.
6. **To-dos are published one at a time.** An unpublished to-do is absent from the employee's API
   response, not hidden by the UI.
7. **Case close.** `destroy-case` (dry run by default) plus the mandatory confirmations; destroying
   `PILOT_ENCRYPTION_KEY` crypto-shreds anything left in backups.

Throughout, the enterprise contact sees only `{role, status, updatedAt}`, and MeritX admins see
status, the access log and a four-field account list — never case substance.

## Not indexed / not public
- `GET /robots.txt` → `User-agent: * / Disallow: /`, no sitemap.
- `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex` on **every** response.
- `<meta name="robots" content="noindex...">` in the only HTML page.
- No `/uploads` static route; downloads only via `POST /api/materials/:id/download-url` → `/files/:id?exp&sig` (≤ 300 s, default 60 s, HMAC-signed, bound to the issuing session, visibility re-checked).
- Strict CORS: no wildcard; foreign-origin state-changing requests are rejected (CSRF).
- Landing's `/workspace/` entry can redirect to the separate sign-in page after deployment.
  Keep the workspace origin out of the public sitemap.
- The public Netlify site returns a forced 404 for `/pilot` and `/pilot/*` (`netlify.toml`, tested in `test/netlify-public-site.test.ts`).

See `docs/DEPLOYMENT.md`, `docs/AUDIT_ANCHORING.md` and `docs/TODO_audit_log_and_case_destruction.md`.
`docs/LAUNCH_GATES.md` collects the things a human must decide before any real case data — what
each gate blocks, who opens it, and how.
`docs/SECURITY_REVIEW.md` records the pre-launch review of these three PRs: what was found and
fixed, and what was looked at and deliberately left as it is.

## Encryption at rest (PR2)
`src/crypto.ts`: AES-256-GCM, a fresh IV per write, and AAD bound to each record id. The key comes from
`PILOT_ENCRYPTION_KEY` (or `_FILE`). `state.enc`, every blob in `blobs/`, and every line of `access.log.enc`
are ciphertext. Uploads stay in memory and are encrypted before they are written. The store refuses to start
with a wrong key or with leftover plaintext. Destroying the key crypto-shreds all data and backups.

## AI (PR2)
`src/ai/provider.ts`. The lawyer triggers `POST /api/assessment/generate`. It needs a visa type chosen by the lawyer,
and the lawyer picks which materials are sent. Files go inline. No vendor Files API is used, and OpenAI calls set `store:false`.
Prompts come from the untracked `AI_PROMPTS_FILE`. The result is an **unapproved** draft. See `docs/AI_VENDOR_VERIFICATION.md`.

## Audit log + case close (PR3)
- Every access-log append prints `{"event":"access_log_anchor","seq":N,"entries":N+1,"hash":"..."}` to stdout.
  Render keeps it in its log store, separate from the disk, so it is the external anchor for audits. Check
  the log against it with `GET /api/access-log/verify?seq=&hash=` or `npm run verify-access-log:prod -- --seq N --hash H`.
  There is also an optional daily anchor email (`PILOT_ANCHOR_EMAIL_ENABLED`, off by default; no SMTP provider chosen yet). See `docs/AUDIT_ANCHORING.md`.
- `npm run destroy-case:prod` (production image, `node dist/src/scripts/destroy-case.js`) / `npm run destroy-case` (dev).
  Dry run by default. It reports complete only with `--ack-render-snapshots-deleted` and `--ack-ai-vendor-data <vendor>=<days|zero>`.
  See `docs/TODO_audit_log_and_case_destruction.md`.

## Lawyer draft matter register

For a local walkthrough with synthetic matters, set `PILOT_DRAFT_REGISTER_DIR` to a private
directory outside the pilot case and web root. Supply a separate random 32-byte base64 key
through `PILOT_DRAFT_REGISTER_KEY_FILE` or `PILOT_DRAFT_REGISTER_KEY`, then restart the pilot.
Leave both settings unset to keep the register disabled.

Sign in as a lawyer and open **Manage draft matters**. Enter an internal reference, create
a draft, and use the matter selector to view or update its status. Each account sees its own
register. **Back to pilot case** returns to the existing questionnaire, materials and assessment.

For an employee walkthrough, select a synthetic draft, choose an employee and click
**Send case invitation**. The invitation appears on that employee's home screen after
sign-in or refresh. Open **Accept invitation for** the matter, confirm its consent, submit
the questionnaire, and upload a synthetic document. The lawyer can select **View intake**
on the same draft to read the answers and download the file. Invitations are delivered in
the app. Each draft has one assigned employee. To invite different employees across
drafts, enable the draft register, add employees to the existing account allowlist, set
`PILOT_MAX_ACCOUNTS` for the new total, and set `PILOT_PRIMARY_EMPLOYEE_ID` to the original
case employee's existing account ID. On startup with multiple employees, pilot records
that original case assignment. Other employees enter through **My matters**.

### Enterprise trial

Enable the draft register and give the trial participants individual allowlisted accounts.
Use one pilot instance per enterprise and law firm pairing. Configure the primary employee
ID and account cap as described above when adding more than one employee.

1. HR signs in to **Enterprise workspace** and sends an internal reference, employee work
   email and brief request to the law firm.
2. The lawyer opens **Case requests and drafts** and accepts or returns the request. A
   return includes a message that HR can use to revise and resubmit. After acceptance,
   the lawyer sends a case invitation to the allowlisted employee matching the work email.
   For an employee without an account, the workspace administrator provisions it first.
3. The employee opens the invitation from **My matters**, reads the consent document,
   submits the questionnaire and uploads supporting files.
4. HR uses **Refresh progress** to see each request’s current stage and next action.
   The employer can see its original request and the lawyer’s return message. Intake
   answers, materials, assessments, and notes remain accessible only to their case roles.

After initial intake, the attorney can open **Document requests** in a case and ask for
a specific document. The employee sees pending requests in **My cases**, uploads a file
under **Supporting files**, and submits the selected file against the request. The attorney
accepts it or returns it with instructions. HR sees when the case is waiting on documents
or on attorney review. Document names, instructions and attachments stay in the case.

For a hosted trial, follow [deployment setup](docs/DEPLOYMENT.md) and the
[launch gates](docs/LAUNCH_GATES.md). Use fictional data until the firm approves the
production consent and completes the applicable vendor checks.

### MVP playbook checklist

In the pilot case or under **View intake** for a draft, the lawyer can select a playbook
and scenario, then link uploaded files to checklist items. The checklist shows required
items awaiting a linked file. A linked file records the lawyer's classification and still
requires substantive review. The selection and file links are encrypted with the case.

`../app/server/playbooks/*.json` is the canonical playbook source. The full definitions
used by the pilot are generated into `src/playbookDefinitions.json`; do not edit that file
directly. After changing a source playbook, run `npm run sync:pilot-playbooks` from the
repository root. CI checks that the generated copy is current. The pilot uses the selected
definition against the files stored in the same encrypted case.

### MVP petition preparation

The lawyer opens **Open petition preparation** in the original case or under **View intake**.
Review facts and their sources, edit follow-up questions and the petition letter, and choose
which uploads to include as exhibits. Save and sign off to export the exhibit index, letter,
and selected PDF, image, or plain-text exhibits as a single PDF.

The form editor reuses the MVP's G-28, I-140, I-485 and I-765 field definitions and PDF
templates. It prefills matching identity fields from case facts and questionnaire answers.
Review the applicable form, complete and save its fields, then sign off to export its
PDF separately. Verify the bundled template edition before filing. The PDF text renderer
currently uses the standard Helvetica character set.

Current structured-analysis findings can be reviewed in petition preparation and imported
selectively into the saved petition draft. Existing facts are preserved, cited source IDs
remain attached, and matching identity facts flow into form previews. Imported follow-ups
are added to the petition checklist; all imported content remains lawyer-reviewed.

To enable draft AI extraction, configure the pilot's verified provider and add a
`petition` object with `system` and `user` strings to the untracked `AI_PROMPTS_FILE`.
Extraction requires recorded consent for the selected case. It uses that case's
questionnaire and the files the lawyer explicitly checks. The supported substitutions
are `{{fields}}`, `{{answers}}`, `{{materials}}`, `{{playbook}}`, and `{{transcript}}`.
The lawyer reviews extracted facts, sources, follow-ups and the letter before saving.

### Consultation, playbook and research tools

Open **Consultation and playbook tools** in a case. Upload an MP3 or WAV to that case,
then transcribe it and summarize the transcript. The lawyer can edit and save both.
When extracting petition facts, explicitly select the saved transcript to include it.
Audio transcription and source-linked public research require a verified Gemini model
with audio and Google Search support. Enter public search topics without private case details.

The playbook editor can copy an MVP template into the encrypted case, simulate it with
sample facts, and suggest edits with Copilot. Saved playbooks are selectable in that case's
checklist. The checklist suggests classifications for selected uploads and lets the lawyer
apply each suggestion. In petition preparation, select a passage to revise or regenerate
the letter from saved facts. Review the results before saving and signing off.

For outbound consultation recording, enable `PILOT_TWILIO_ENABLED=true` and configure
`TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` (or its `_FILE` variant),
`TWILIO_PHONE_NUMBER`, and `PILOT_LAWYER_PHONE`. Use a verified Twilio number and E.164
phone numbers. The lawyer confirms prior recording permission before dialing. Twilio calls
the lawyer first, connects the client, and records the connected call. Use **Import call
recording** after the call to store a case-scoped copy. Review Twilio's recording retention
settings and include the vendor copy in the case closeout. Existing inbound recordings
can be downloaded from the account and uploaded as audio to the appropriate case.

Run one server process per register directory. Each lawyer's references and statuses are
stored together in an encrypted file. Each draft's consent, answers, and materials live
under its own intake directory with a key derived from the register key and matter ID.
Marking a draft closed retains its entry. The pilot
case destruction command operates on the pilot case only. Register retention and individual
matter deletion need to be defined before using the register with real cases.
