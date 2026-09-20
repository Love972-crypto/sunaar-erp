# Authentication UI checkpoint

Scope was pre-authorized by the master implementation request and root's bounded auth plan. Modified files: `web/src/components/AuthLayout.jsx`, `web/src/pages/Login.jsx`, `web/src/pages/ForgotPassword.jsx`, `web/src/styles/auth.css`. No AuthContext, backend, router permission, session policy or dependency changes belong to this slice. Read the existing auth controller/routes, the auth-patterns premium reference and design-system behavioral rules before implementation.

## Audit and implementation

The desktop layout blocked the usable form behind a decorative Three.js intro until its first frame or a four-second cap. Authentication now renders immediately with static Sunaar typography, a quiet light glass form and the Anvatrix text credit. The unused intro module remains untouched; AuthLayout no longer imports it. The duplicate sign-in busy veil and purple control overrides are removed, leaving shared input/button loading and focus behavior.

Login and all recovery stages use canonical `AppInput` and `AppButton`. Validation focuses the first invalid field, and server errors remain in the form with focus and retry. Synchronous guards prevent duplicate submits before React's disabled state renders. In-flight fields and stage-navigation controls are unavailable; there is no second overlay. A temporary sign-in/service error preserves entered email and password; invalid credentials clear the password while preserving email. Missing display names do not break a successful sign-in. Internal router return locations retain query/hash; malformed/external destination objects are rejected. Existing inventory home override, vendor default home and router role gates remain intact.

Recovery still calls the existing email → verify OTP → reset APIs and uses the same password policy (eight characters, upper/lowercase and a number), six-digit client code and 45-second resend cooldown. The single shared text input supports paste, numeric keyboard and `one-time-code` autofill without dropping leading zeros. Email success copy is conditional, matching the backend's registration privacy response. A successful resend clears the previous code because the server invalidates it. Invalid/expired codes are recoverable; failed reset retains the form, with an explicit new-code restart that clears code/token/passwords and keeps email. Successful reset returns to sign-in. Tokens/password drafts stay only in component memory; no new browser persistence or logging.

`Unauthorized.jsx` shares the auth canvas CSS; its existing class contract is retained without changing its logic. Its render is part of auth regression coverage.

## Canonical component map

| Capability | Canonical owner | Source of truth | Allowed variants | Verification |
| --- | --- | --- | --- | --- |
| Form | AppInput / AppButton | Shared components and existing auth API | Email, current/new password, numeric-text OTP; primary/secondary | First-invalid focus, field errors, guarded submit, retry, autofill and paste |
| Toast | react-hot-toast application host | Existing main.jsx Toaster | Success confirmation | Error feedback stays inline; success does not expose registration |

## Verification and limits

JSX parse checks for all three changed React files and `git diff --check` passed. The exact four-file premium static audit reports **0 errors, 0 warnings and 0 unresolved findings** in `evidence/auth-ui-static-audit.json`. This is scoped evidence, not a claim that legacy application-wide findings are resolved.

`web/test/auth.browser.mjs` passed 360, 390, 430, 768, 1024, 1280, 1440 and 1920 widths with zero page errors and no intro/Three.js requests. It uses only synthetic email/code/password/account fixtures; all API calls are intercepted and all other nonlocal requests blocked. Each width completes email → OTP → password reset with spaced paste preserving the leading zero, correct stage focus/autofill and no page overflow. Additional checks prove first-invalid/error focus, duplicate sign-in/email request guards, 503 retention/retry, generic 401 feedback clearing only password, invalid code recovery, resend clearing the old code, expired-reset restart, actual protected-route return query/hash, role home destinations, rejected external returns and the shared access-denied canvas. Login controls pass Oswald and mobile 44px touch checks. Browser verification exposed the shared password visibility action at 36px; root fixed its mobile target to 44px before the passing rerun.

No real emails, credentials, deliveries, server OTP expiry clock or production backend writes are tested. The browser's simulated clock only advances the existing client resend timer. Synchronous request guards on verify/reset are implemented through the same recovery helper; the explicit duplicate-request fixture asserts sign-in and email stages. Shared/session behavior and backend authentication remain separately owned by root.

Run with the bundled Playwright dependency path in `SUNAAR_QA_NODE_MODULES`, a local preview in `SUNAAR_QA_BASE` (default `http://127.0.0.1:5174`), then `node web/test/auth.browser.mjs`. Evidence is written to `docs/implementation/evidence/auth-browser.json` and synthetic auth screenshots. Root owns the integrated production build and shared/session regression.

Roll back only these UI changes if needed; no data migration or account change requires rollback. Full ERP completion is not implied by this bounded checkpoint.
