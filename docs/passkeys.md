# Owner verification

Apply scripts/cloud-passkeys.sql to the private database before deploying.
Use the canonical HTTPS origin in a recent browser with WebAuthn JSON support.
Sign in at /passkey and create a platform passkey.
The hosted role can only insert inactive candidates.
Check the displayed 16-character SHA-256 public key fingerprint with the owner outside the browser.
In the Neon administrative SQL console, compare it with the first 16 hex characters of sha256(public_key) and verify the registration time.
Activate only a unique matching recent candidate in a transaction.
There is no session-only fallback or browser reset.
If the key is lost, use an independently protected Neon administrator account to deactivate it and repeat enrollment.
Keep admin credentials out of agent workspaces.
Keep provider accounts independently protected since database or deployment administrators can bypass the application.

All hosted MCP clients use the same proposal protocol.
Present review_url privately, never visit it for the owner, and check read_write_receipt with the original request_id.
For an owner client, the review page obtains a single-use challenge bound to the live session, grant and exact proposal.
Browser save and import endpoints return HTTP 428 with options for a verified WebAuthn assertion.
Repeat the exact request with X-Tbrain-Passkey containing JSON with challenge and response, preserving the X-Tbrain-Reference ISO timestamp for stories.
The first response without options requires enrollment.
No text command, client flag or agent key substitutes for the owner signature.
Verify the displayed content in a trusted browser before touching the sensor.
Local CLI access with database credentials is outside this boundary.

## Isolated memory writer cutover

Run this from a trusted macOS account with no agent control.
Keep agents in a standard account without administrator credentials, access to recovery email or access to the trusted account's browsers.
Do not sign into provider consoles from an agent browser, including through existing GitHub or Google sessions.
Revoke other sessions and unused provider tokens from the trusted account.
Keep both projects disconnected from Git and deploy only an independently reviewed, pinned commit.
Do not run scripts from a writable agent checkout as an administrator.

1. Confirm the existing approval origin and key before granting any new access.
   In the Neon SQL editor read the full public key hash with
   `select encode(sha256(public_key),'hex') from tbrain_access.passkeys where active`.
   Compare the first 16 characters with the independently recorded enrollment fingerprint.
2. Apply scripts/cloud-journal.sql then scripts/cloud-isolate.sql on the intended main branch.
   The second transaction revokes hosted content writes, including story and import, and creates a role without login.
   Review all other login roles, inherited roles and security-definer functions separately.
   Existing deployments share the same reader role and must remain unable to insert.
3. In a trusted administrative session enable LOGIN for tbrain_signed_writer and set its password using a secure password prompt such as psql's backslash-password command.
   Never put literal passwords in SQL history, files or command arguments.
   Do not create a Neon console administrator for the writer.
4. Deploy the same reviewed release as an independent Next.js project with production-only DATABASE_URL for tbrain_signed_writer, TBRAIN_OWNER_KEY_SHA256 for the full hash, and TBRAIN_ORIGIN for the original approval origin.
   Leave all other application secrets and TBRAIN_WRITER_ORIGIN unset on the writer.
   A public POST /commit must reject unsigned input.
   Do not enable preview deployments or give GitHub Actions deployment secrets.
5. On the original reader project keep its existing restricted database URL.
   Set TBRAIN_WRITER_ORIGIN to the independent HTTPS writer origin without a trailing slash.
   Leave TBRAIN_OWNER_KEY_SHA256 unset there.
   Deploy the reviewed release.
   If the writer is unavailable leave writes paused.
   Never grant content inserts back to the reader to recover service.
6. Review a real proposal in the trusted browser, approve it, and check its receipt.
   Save the displayed journal head independently outside the database.
   Verify subsequent exports ordered by seq with verifyHistory in lib/signed-memory.mjs, using the independently saved credential ID, public key bytes, origin and checkpoint.
   The journal authenticates new approvals, not old records or arbitrary SQL results.
   A database administrator can alter the actual tables or restore an older snapshot.
   A compromised browser can misrepresent what it asks you to sign.
   User verification can use the device unlock method instead of biometrics.
