# Public email code sign-in

The primary account signs up and signs in through a six-digit email code when the
public auth config advertises it. Both public forms offer this method alone. The
address field supports password manager autofill. The labeled code field supports
paste and system autofill. Verification starts the same account session and
continues the first-party Agent and Desktop authorization.

The coordinator serves `emailCodeEnabled` only when `MYCELLIOS_EMAIL_CODE_AUTH=true`
and a Turnstile site key is configured. The identity service enforces Turnstile on
`POST /auth/v1/otp` and rate limits on both issuance and `POST /auth/v1/verify`.
The UI does not store codes or password data.

## Isolated qualification and activation

1. Test the deployed GoTrue version with a dedicated database and a captured SMTP
   inbox. Serve `deploy/identity-mail/email-code.html` from a trusted internal HTTPS
   URL. Configure both `GOTRUE_MAILER_TEMPLATES_CONFIRMATION` and
   `GOTRUE_MAILER_TEMPLATES_MAGIC_LINK` to use it. GoTrue sends the confirmation
   template for an unconfirmed or new account and the magic-link template for a
   returning account. Keep email auto-confirmation off and keep the recovery
   template for password users. Configure the issuer for six digits.
2. Apply `deploy/primary-account-email-code.sql` with the identity migration owner.
   A pending account may contain a password set before mailbox verification.
   First email confirmation clears that password. Existing confirmed users keep
   their stored password and identity. Retain the original schema and verify
   the migration with an unconfirmed and a confirmed account.
3. At the primary identity ingress include
   `deploy/identity-mail/email-code-gateway-map.conf` at Nginx `http` scope.
   Apply `if ($mycellios_email_code_denied) { return 403; }` in the primary
   identity `server` block only. Retain the existing proxy headers and CORS
   preflights. The filter denies public password and provider login routes
   and preserves JSON refresh, email-code requests and the first-party OAuth
   server routes under `/auth/v1/oauth/`. Keep Kong and GoTrue off public ports
   and apply the policy to any other public routes to this identity authority.
   Verify the direct identity origin and any site proxy. Coordinate the ingress,
   templates and public UI flag as one reversible cutover.
4. Verify no-token and invalid-token requests are rejected, accounts are
   unconfirmed before code verification, and code reuse is rejected. Exercise
   signup and returning sign-in with fresh codes, rejection of the former login
   methods, session refresh and Desktop's central OAuth continuation. Verify
   returning accounts keep their identity, Space and Credits and check for
   accounts without an accessible email before switching. Record delivery to a
   real test mailbox and resend behavior before enabling production.
5. Roll back by disabling the coordinator flag and restoring the previous mail and
   gateway settings. Remove only the new confirmation trigger if reverting that
   database change. Passwords cleared before mailbox ownership was established
   stay invalidated. Code-created accounts retain the same email identity and
   can set a password via the existing recovery flow if needed.
