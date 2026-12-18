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
