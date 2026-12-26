# PropTrove API Documentation

Base URL: `http://localhost:<PORT>`

## Conventions

- All responses: `{ "status": "AK", "data": ... }` (success) or `{ "status": "NAK", "message": "..." }` (failure). Some failures also carry a machine-readable `code` next to `message` (`{ "status": "NAK", "message": "...", "code": "INVITE_EXPIRED" }`); branch on `code`, not on the message text. Each endpoint lists the codes it can return — except express-validator failures, which return `{ "errors": [...] }` with no `status` field (see [Common Error Responses](#common-error-responses)). Upload rejections (wrong file type, too large, too many files) use that same `{ "errors": [...] }` shape with `field: "files"` (or `"photo"`) — see [File Uploads](#file-uploads) below.
- Auth: `Authorization: Bearer <token>` header on all protected routes
- **A record you don't own is `404`, never `403`** — the same answer as a record that doesn't exist, so IDs can't be probed (a malformed ID is `404` too). `403` means only that your role can't use the route, or your account is unverified/inactive; it never depends on which record you asked for. See [ADR-0009](docs/adr/0009-not-yours-is-404.md).
- Token lifetime: 1 hour (session JWT)
- User types: `admin`, `property_owner`, `tenant` — numeric IDs `1`, `2`, `3` respectively (see [User Types](#lookup-tables)). `POST /auth/register` accepts only `user_type_id: 2`.
- **IDs:** UUID strings for user-created records (`user_id`, `property_id`, `file_id`, `agreement_id`, tenant IDs, etc.); small integers for lookup-table records (`gender_id`, `country_id`, `property_type_id`, `agreement_duration_id`, etc.).
- **Numeric fields are returned as strings**, not JSON numbers — `pg` serializes `DECIMAL`/`NUMERIC` columns as strings to avoid float rounding. This affects `rent_amount`, `security_deposit`, `advance_amount`, `property_value`, `amount` (Payments), and all `*_in_years`/`*_percentage` lookup values (e.g. `"rent_amount": "25000.00"`). Parse before doing arithmetic. **`payment_reference` is also a string** for the same reason — it's `BIGSERIAL`, and `pg` stringifies `bigint` too since it can exceed JS's safe integer range. By contrast, computed fields the backend already parsed to a number before responding — `rent_in_force`, `paid_amount`, `arrears`, `total_rent_collected` (Payments/Statement endpoints) — come back as real JSON numbers, not strings. Check each endpoint's field list below rather than assuming.
- **Timestamps** (`created_at`, `updated_at`, `dob`, `paid_on`, `covers_period_start`, etc.) are ISO 8601 UTC strings, e.g. `"2026-08-16T11:25:58.461Z"`. Fields that are calendar dates in Bikram Sambat, not Gregorian (`period_start_bs`, `statement_date_bs`, everywhere a Payment endpoint mentions "BS") come back as a structured object instead — `{ bs_year, bs_month, month_name, day }` — never a string, since BS has no single standard string format. See [Payments](#payments-property-owner).
- **No pagination** on most endpoints — list endpoints return the full result set every time. Two exceptions: the Payment Ledger (`GET /property-owner/payments`) paginates by `limit`/`offset` — see [Payments](#payments-property-owner) — and the Activity feed (`GET /property-owner/activity`) paginates by opaque cursor — see [Dashboard](#dashboard-property-owner).
- **"Today" is the Asia/Kathmandu date**, never the server's clock zone. Every "today", "this month", "due so far" and default Fiscal Year is computed from it. Endpoints that report a period echo the boundary dates they used (`period`, `as_of`, `from`/`to`, `statement_date`) — render those rather than recomputing them in the browser, or the two will disagree for the first 5h45m of every UTC day.
- **CORS** is open to all origins (`cors()` with no options) — no preflight/origin restrictions to work around.
- **No rate limiting** is currently enforced on any route.
- **Empty-list behavior is not uniform** — some list endpoints return `200` with `data: []`, others return `404`. See the table below; get this wrong and empty results will render as an error state instead of an empty state (or vice versa).

  | Returns `200` + `data: []` when empty | Returns `404` when empty |
  |---|---|
  | `GET /user/files`, `GET /user/property-files`, `GET /user/properties` | — |
  | `GET /property-owner/tenants`, `GET /property-owner/tenant/:id/files` | `GET /admin/property-owners`, `GET /admin/property-owners/documents` |
  | `GET /property-owner/agreements`, `GET /property-owner/tenant/:id/agreements`, `GET /tenant/agreements` | `GET /admin/properties`, `GET /admin/properties/documents` |
  | `GET /property-owner/tenant/:tenantId/agreement/:agreementId/payments`, `GET .../agreement/:agreementId/statement` (empty `periods`, not the statement itself) | — |
  | `GET /property-owner/dashboard`, `GET /property-owner/arrears`, `GET /property-owner/activity` (zeroed counters / empty `items` / empty `data`) | — |
  | All plain lookup-table `GET /<lookup>` (no filter) — country, province, district, municipality, gender, user-type, file-category, property-file-category, property-type, agreement-duration, increment-duration, increment-percentage, payment-period, payment-purpose, payment-method | Filtered lookup endpoints — `GET /province/by-country`, `GET /district/by-province`, `GET /municipality/by-district` |

---

## File Uploads

`file_path` on a Document is an internal storage location, not a name: new files are stored as `<root>/<user_id>/<uuid><ext>`, older ones in a name-based layout. Don't parse it or show it; show `file_name` (a readable label) or `original_name`, and view files through their `view-url` endpoint.

Applies to every `multipart/form-data` Document upload endpoint: `POST/PUT /user/file`, `POST/PUT /user/property-file/:id`, `POST/PUT /property-owner/tenant/:tenantId/upload-files` and `.../file/:fileId`, `POST /property-owner/tenant/:tenantId/agreement/:agreementId/files`, and `POST /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipts`. Send files in the `files` field. Allowed types: JPEG, PNG, PDF. Limits: 10 MB per file and 10 files per request, except Payment receipts: **5 MB** per file, at most 5 files. (The user, property and tenant file routes then accept only one file per request — see each endpoint.)

The tenant profile photo (`PUT /property-owner/tenant/:tenantId/photo`) has its own rules: JPEG/PNG, 2 MB, one file in the `photo` field.

**Rejections** — a wrong type, a file over the limit, too many files, or the wrong field name — come back on every upload endpoint as the `400` validation envelope, never an HTML error page:
```json
{ "errors": [{ "field": "files", "message": "each file must be at most 10 MB" }] }
```
`field` is `"photo"` for the profile photo. (Earlier builds returned Express's HTML `500` page for these on the user, property and tenant file routes; that gap is closed.)

---

## Auth (`/auth`)

### POST /auth/register
Create a new user account. Sends a verification email (link valid **24 hours**) before the account is usable.

**Body:**
```json
{
  "email": "string (max 100)",
  "password": "string (7–14 chars, 1 uppercase, 1 digit, 1 special char)",
  "user_type_id": "integer — must be 2 (property_owner)"
}
```
**Fails if:** `user_type_id` is anything but `2` (`400`, `errors[].field = "user_type_id"`). Admins can't self-register, and Tenants are created by their Property Owner (`POST /property-owner/tenant`).
**Response:** `{ status, message, data: user }` — `data.user` no longer includes the password hash (stripped server-side before the response is built).

> The verification token is only emailed. When the server runs with `EXPOSE_EMAIL_TOKENS=true` (local development without a mail sender, never production), the response also carries it as `token`; otherwise the key is absent.

---

### POST /auth/resend-verification
Re-send the verification email for an unverified account. *(Not documented previously — exists and is routed.)*

**Body:** `{ "email": "string" }`

**Fails if:** email not found (`404`), account already verified (`400`).

---

### GET /auth/verify-email
Verify email address from the link sent after registration.

**Query:** `?token=<verificationToken>`

Only a verification token works here: a reset or Invite token is `400` "Invalid or expired token". (Verification links sent before token purposes existed still work until they expire.)

---

### POST /auth/login
**Body:**
```json
{
  "email": "string",
  "password": "string"
}
```
**Response:** `{ status, data: user, token: jwtToken }` — `data` is the `users` row with the password hash stripped, plus the role: `user_type_id` (`1` | `2` | `3`) and `user_type` (`"admin"` | `"property_owner"` | `"tenant"`). Route by `user_type`.

**Fails with** (checked in this order; the first that applies wins):

| Status | `code` | `message` | When |
|---|---|---|---|
| `400` | — | "Invalid email" | No user has this email |
| `403` | `INVITE_PENDING` | "Check your email for your invite, or ask your Property Owner to resend it." ("…ask another admin…" for an admin) | A Tenant or admin who hasn't set a password from their [Invite](#post-property-ownertenant) or [Admin Invite](#admin--admins-adminadmins) yet. Checked before the password, so an invitee never sees "Invalid password". |
| `400` | — | "Invalid password" | Wrong password |
| `403` | `NOT_VERIFIED` | "User not verified" | Email not verified |
| `403` | `INACTIVE` | "User is inactive" | Account deactivated |
| `403` | `PASSWORD_EXPIRED` | "Password expired. Please reset or change your password." | Password last changed over 1 year ago. **Was `400` without a code; now `403`.** |
| `403` | `OWNER_INACTIVE` | "Your Property Owner's account isn't active. Contact them for access." | Tenants only: no linked Property Owner is both active and verified (a Tenant with no Ownership Link gets this too). One active, verified owner is enough. |

> The owner gate runs at login only. A Tenant session that started before their Property Owner was deactivated keeps working until its 1-hour JWT expires.

> express-validator failures (malformed email, a password that doesn't meet the policy) are still `400` `{ errors: [...] }`, before any of the above.

---

### POST /auth/forgot-password
Send a password reset link to email. Reset token valid 15 minutes.

**Body:** `{ "email": "string" }`

**Response:** `{ status: "AK", message }`. The reset token is only emailed; with `EXPOSE_EMAIL_TOKENS=true` the response also carries it as `token`, as for registration.

---

### POST /auth/reset-password
Sets a password from an emailed link. Used by the forgot-password link, the Tenant [Invite](#post-property-ownertenant) link and the [Admin Invite](#admin--admins-adminadmins) link.

**Query:** `?token=<resetToken | inviteToken>`

**Body:**
```json
{
  "newPassword": "string",
  "confirmNewPassword": "string"
}
```

**Response:** `{ status: "AK", message: "Password reset successfully" }`

- **Reset token** (15 minutes, from `/auth/forgot-password`): sets the password and `password_last_changed`. Also clears the user's `invite_pending` and sets `is_verified = true` (the emailed link proves they control the address).
- **Invite token** (7 days, from `POST /property-owner/tenant`, `POST /admin/admins` or their `.../invite` resends): works only while the user is still invite pending. Sets the password and `password_last_changed`, clears `invite_pending` and sets `is_verified = true`. A used Invite token is `400` "Invalid or expired token"; it can't later act as a reset link.
- Any other token (a verification token, a session JWT) is `400` "Invalid or expired token".

**Fails with:**

| Status | `code` | `message` |
|---|---|---|
| `400` | `INVITE_EXPIRED` | "This invite has expired, ask your Property Owner to resend it" |
| `400` | — | "Invalid or expired token" (bad, expired reset, wrong-purpose or used token) |

---

### POST /auth/change-password
**Auth:** `admin`, `property_owner`, `tenant`

**Body:**
```json
{
  "oldPassword": "string",
  "newPassword": "string",
  "confirmNewPassword": "string"
}
```

---

## User Profile (`/user`)

All routes require `Authorization` header.

### GET /user
**Auth:** `admin`, `property_owner`, `tenant`

Returns the authenticated user's profile (joins `users` + `user_details`).

**Response data fields:** `user_id, email, user_type_id, user_type, first_name, last_name, middle_name, dob, father_full_name, nin_number, mobile_number, citizenship_number, citizenship_issue_date, bank_account_number, bank_name, is_verified, is_active, password_last_changed, created_at, updated_at`

`user_type_id` (`1` | `2` | `3`) and `user_type` (`"admin"` | `"property_owner"` | `"tenant"`) are the caller's role, the same as on `POST /auth/login`, so the FE can route by role after a reload.

---

### GET /user/profile
**Auth:** `admin`, `property_owner`, `tenant`

Returns the authenticated user's full profile with resolved gender, birth country, province, and district names (joins `users` + `user_details` + `gender` + `country` + `province` + `district`).

**Response data fields:** `user_id, email, first_name, middle_name, last_name, dob, father_full_name, nin_number, mobile_number, citizenship_number, citizenship_issue_date, bank_account_number, bank_name, is_verified, is_active, password_last_changed, created_at, updated_at, gender_id, gender, birth_country_id, birth_country, birth_province_id, birth_province, birth_district_id, birth_district`

---

### GET /user/address
**Auth:** `admin`, `property_owner`, `tenant`

Returns the authenticated user's address with resolved country, province, district, and municipality names.

**Response data fields:** `address_id, country_id, country, province_id, province, district_id, district, municipality_id, municipality, ward_number, street_name, house_number, contact_number_1, contact_number_2, contact_address`

---

### POST /user
**Auth:** `admin`, `property_owner`

Save user details + address in a single transaction. Inserts on first call, updates on subsequent calls (safe to call on every profile page save).

**Body:**
```json
{
  "first_name": "string (max 50, letters/spaces/hyphens)",
  "middle_name": "string (optional, max 50)",
  "last_name": "string (max 50)",
  "gender_id": "integer",
  "dob": "date (YYYY-MM-DD, before today)",
  "birth_country_id": "integer",
  "birth_province_id": "integer",
  "birth_district_id": "integer",
  "father_full_name": "string (max 100)",
  "nin_number": "string (max 10, alphanumeric)",
  "mobile_number": "string (10–15 digits)",
  "citizenship_number": "string (max 20, alphanumeric/hyphens/slashes)",
  "citizenship_issue_district_id": "integer",
  "citizenship_issue_date": "date (before today)",
  "bank_account_number": "string (max 20)",
  "bank_name": "string (max 100)",
  "address_country_id": "integer",
  "province_id": "integer",
  "district_id": "integer",
  "municipality_id": "integer",
  "ward_number": "string (numeric, max 3 digits)",
  "street_name": "string (3–100 chars)",
  "house_number": "string (optional, max 10)",
  "contact_number_1": "string (5–15 digits)",
  "contact_number_2": "string (optional, 5–15 digits)",
  "contact_address": "string (5–200 chars)"
}
```

---

### PUT /user/details
**Auth:** `admin`, `property_owner`

Update user details. `mobile_number` cannot be changed.

**Body:** Same fields as POST /user details section (excluding address fields). `mobile_number` must match existing.

---

### PUT /user/address
**Auth:** `admin`, `property_owner`

**Body:** Address fields from POST /user (`country_id, province_id, district_id, municipality_id, ward_number, street_name, house_number, contact_number_1, contact_number_2, contact_address`)

---

### DELETE /user
**Auth:** `admin`, `property_owner`

Deletes the authenticated user and their upload directory.

---

> `GET /user/details?mobile_number=` (any user's details by mobile number) has been **removed**: it returned another user's personal details to any owner. See [ADR-0009](docs/adr/0009-not-yours-is-404.md).

---

## User Files (`/user/file`)

**Auth:** `admin`, `property_owner` (write); `admin`, `property_owner`, `tenant` (read)

File uploads are `multipart/form-data`. Allowed types: JPEG, PNG, PDF. Max size: 10 MB per file.

### POST /user/file
Upload files for the authenticated user.

**Form fields:** `files` (array, max 10), `file_category_id` (integer)

---

### GET /user/files
Get all files belonging to the authenticated user. Returns an empty array if none exist.

---

The `/:fileId` routes below reach only your own **personal** Documents (the ones with a `file_category_id`, as listed by `GET /user/files`); anything else is `404`. Agreement documents and payment receipts stored under your user are reached through their own routes. Query-string filters (`mobile_number`, `file_category_id`) are ignored on these routes.

### GET /user/file/:fileId
Get a single file record.

---

### PUT /user/file/:fileId
Replace a file. Same form fields as POST. `file_category_id` must be the file's current category (`404` otherwise).

---

### DELETE /user/file/:fileId
**Auth:** `admin`, `property_owner`

---

### GET /user/file/:fileId/view-url
Generate a short-lived signed URL for viewing a file directly in a browser or document viewer (e.g. `<iframe>`, `<embed>`, PDF.js).

**Auth:** `admin`, `property_owner`, `tenant`

**Response:**
```json
{ "status": "AK", "data": { "url": "http://host/files/view/<token>" } }
```

The token is valid for **5 minutes**. Pass the URL directly to any viewer — no `Authorization` header required.

---

### GET /files/view/:token *(public)*
Serve the raw file bytes for a previously issued view token. No authentication header needed.

- Returns the file with its original `Content-Type`.
- Returns `401` if the token is missing, invalid, or expired.

**Typical usage:**
```html
<iframe src="<url from /view-url>" />
```
or fetch as a blob for PDF.js:
```js
const { data } = await fetch('/user/file/:fileId/view-url', { headers: { Authorization: `Bearer ${jwt}` } }).then(r => r.json());
const pdf = await pdfjsLib.getDocument(data.url).promise;
```

---

## Properties (`/user/property`)

**Auth:** `admin`, `property_owner`

### POST /user/property
**Body:**
```json
{
  "country_id": "integer",
  "province_id": "integer",
  "district_id": "integer",
  "municipality_id": "integer",
  "ward_number": "string (numeric)",
  "street_name": "string (3–100 chars)",
  "house_number": "string (optional, max 10)",
  "property_type_id": "integer",
  "property_name": "string (3–100 chars)",
  "property_description": "string (optional, max 500)",
  "property_value": "number (optional, max 15 digits)",
  "land_area_sqft": "number (optional, > 0, ≤ 999999999)",
  "land_area_unit": "\"ropani\" | \"bigha\" (required if land_area_sqft is set, otherwise omit or null)",
  "number_of_units": "integer (optional, 1–999)",
  "year_built_bs": "integer (optional, 1900–current BS year)",
  "latitude": "number (optional, -90–90, requires longitude)",
  "longitude": "number (optional, -180–180, requires latitude)"
}
```

**Optional details** (`land_area_sqft` … `longitude`): descriptive only, nothing else in the system reads them. Leaving one out is the same as sending `null`.
- **Land area** is stored once in square feet. `land_area_unit` records which system the owner entered it in, so the form can show it back as Ropani–Aana–Paisa–Daam or Bigha–Kattha–Dhur. The frontend does all unit conversion (1 Ropani = 5476 sq ft, 1 Bigha = 72900 sq ft).
- **`year_built_bs`** is a plain Bikram Sambat year (a number), not a `{ bs_year, … }` date object. The upper bound is the current BS year on the Kathmandu calendar.
- **`latitude`/`longitude`** are a map pin and must be sent together. Both `null` clears the pin.
- `number_of_units` is informational. It does not allow more than one tenancy, and `is_vacant` still covers the whole property.

Validation errors use the standard `400` `errors[]` envelope; each message starts with the field name, e.g. `land_area_unit is required when land_area_sqft is provided`, `latitude and longitude must be provided together`, `year_built_bs must be an integer between 1900 and 2083`.

> `is_vacant` is not settable here — it's derived from Agreement state (see [Agreements](#agreements-property-owner)) and flips automatically when an agreement is created or ended.

---

### GET /user/properties
Get all properties of the authenticated user. Returns `200` with `data: []` if the user has no properties.

**Response data fields (per property):** `property_id, user_id, property_type_id, property_type, country_id, country, province_id, province, district_id, district, municipality_id, municipality, ward_number, street_name, house_number, property_name, property_description, property_value, land_area_sqft, land_area_unit, number_of_units, year_built_bs, latitude, longitude, is_vacant, created_at, updated_at`

> The optional details are `null` when unset. `land_area_sqft`, `latitude` and `longitude` are `NUMERIC`, so they come back as strings (`"5476.000000"`, `"27.717200"`). `number_of_units` and `year_built_bs` come back as JSON numbers.

> FK IDs and their resolved names are both returned so the frontend can display names and pre-populate edit form dropdowns without extra requests.

---

### GET /user/property/:id
Get one of your properties by ID.

**Response data fields:** Same as GET /user/properties (single object).

**Fails if:** the property doesn't exist, belongs to another owner, or the ID isn't a UUID (`404` in all three cases — see [ADR-0009](docs/adr/0009-not-yours-is-404.md)).

> `GET /user/property?mobile_number=` (properties by mobile number) has been **removed**: it returned any user's properties.

---

### PUT /user/property/:id
Update a property. Same body as POST. The original fields are replaced in full. The optional details behave differently:
- **Left out** → the stored value is kept, so clients that don't know these fields (admin app, older frontend builds) don't erase them.
- **`null`** → the stored value is cleared. Clearing `land_area_sqft` also clears `land_area_unit`.
- **A value** → replaces the stored value.

`land_area_unit` cannot be sent without `land_area_sqft`, even if an area is already stored. Send both.

---

### DELETE /user/property/:id

**Fails if:** not found or not owned by this user (`404`), the property is not vacant (`400`) — see `is_vacant` note above — or the property has any recorded Payments against it, even through an **ended** Agreement (`400`, `"Property has recorded payments and cannot be deleted"`). This second case is new: a property can read as vacant (all its Agreements have ended) while still carrying real payment history that deleting the property would cascade away. There is currently no way to delete a property once a Payment has been recorded against it.

---

## Property Files (`/user/property-file`)

**Auth:** `admin`, `property_owner`

File uploads are `multipart/form-data`. Allowed: JPEG, PNG, PDF. Max 10 MB.

### POST /user/property-file/:property_id
**Form fields:** `files` (array, max 10), `property_file_category_id` (integer)

**Fails if:** `:property_id` isn't one of your properties (`404`).

---

### GET /user/property-files
Get all property files for the authenticated user. Returns an empty array if none exist.

---

All the `/:fileId` routes below find the file by its ID and its property's owner alone, and return `404` if the file isn't on one of your properties or the ID isn't a UUID. Query-string filters (`mobile_number`, `property_file_category_id`, `property_id`) are ignored on these routes; they still filter `GET /user/property-files`.

### GET /user/property-file/:fileId
Get a single property file record. `data` is a one-element array.

---

### GET /user/property-file/:fileId/view-url
Generate a short-lived signed URL for viewing a property document directly in a browser or document viewer.

**Response:**
```json
{ "status": "AK", "data": { "url": "http://host/files/view/<token>" } }
```

The token is valid for **5 minutes**. Pass the URL directly to any viewer — no `Authorization` header required. See [`GET /files/view/:token`](#get-filesviewtoken-public) for serving details.

---

### PUT /user/property-file/:fileId
Replace a property file. `property_file_category_id` must be the file's current category (`404` otherwise).

---

### DELETE /user/property-file/:fileId

---

## Tenants (`/property-owner`)

**Auth:** `admin`, `property_owner`

Property owners manage their tenants here. Creating a tenant also links them via `owner_tenant`.

> **`admin` role note:** `authorize(["admin", "property_owner"])` lets an `admin`-role user *call* every `/property-owner/tenant/:tenantId/...` and `/property-owner/tenant/:tenantId/agreement/...` route, but every one of those endpoints then checks the Ownership Link against the caller's own `user_id` (`WHERE property_owner_id = req.user.id`) — not against "any owner." In practice this means an `admin` account only succeeds on tenants *it personally created/linked while authenticated as that admin*; it does not grant blanket access to every property owner's tenants. Calling these as `admin` for a tenant linked to a different property owner returns `404`, as for any owner.

Every `/property-owner/tenant/:tenantId/...` route returns `404` if the tenant isn't linked to you or the ID isn't a UUID. Routes that also name an Agreement, Payment or file return `404` if it doesn't belong to that tenant and to one of your properties.

### POST /property-owner/tenant
Create tenant account + details + address in one transaction, and send the Tenant an **Invite**: an email with a link to set their own password, `${BASE_URL}/set-password?token=<inviteToken>&kind=invite`. The Invite token is valid for **7 days**; the Tenant uses it with [`POST /auth/reset-password`](#post-authreset-password).

The Property Owner never chooses the Tenant's password: the Tenant is created with an unusable one, `is_verified = true` (the owner vouches for the email) and `invite_pending = true` until they set it. A `password` in the body is accepted and **ignored** (older clients still send it), and so is `user_type_id`: the user is always a Tenant (`user_type_id` 3).

**Body:** `email` + user details + address:
```json
{
  "email": "string",
  "first_name": "string",
  "middle_name": "string (optional)",
  "last_name": "string",
  "gender_id": "integer",
  "dob": "date",
  "country_id": "integer",
  "birth_province_id": "integer",
  "birth_district_id": "integer",
  "father_full_name": "string",
  "nin_number": "string",
  "mobile_number": "string",
  "citizenship_number": "string",
  "citizenship_issue_district_id": "integer",
  "citizenship_issue_date": "date",
  "bank_account_number": "string",
  "bank_name": "string",
  "address_country_id": "integer",
  "province_id": "integer",
  "district_id": "integer",
  "municipality_id": "integer",
  "ward_number": "string",
  "street_name": "string",
  "house_number": "string (optional)",
  "contact_number_1": "string",
  "contact_number_2": "string (optional)",
  "contact_address": "string"
}
```

**Response:** `{ status, data: { tenant, tenantDetails, tenantAddress }, message }` — `data.tenant` has the password hash stripped, same as `/auth/register`/`/auth/login`, and includes `invite_pending: true`.

> The Invite token is only emailed; with `EXPOSE_EMAIL_TOKENS=true` the response also carries it as `token`, as for registration. The email is sent after the Tenant is saved; if sending fails the Tenant still exists, and the owner can [resend the Invite](#post-property-ownertenanttenantidinvite).

---

### POST /property-owner/tenant/:tenantId/invite
Resend the Invite: a new 7-day Invite token and a new email. Earlier Invite links keep working until they expire or one of them is used. This is also how owners activate Tenants created before Invites existed (they were migrated to invite pending).

**Body:** none.

**Response:** `{ status: "AK", message: "Invite sent" }`, plus `token` (the Invite token) only with `EXPOSE_EMAIL_TOKENS=true`, as above.

**Fails if:** the Tenant isn't linked to you (`404`), the Tenant has already set a password, i.e. isn't invite pending (`400`), or the email can't be sent (`500`).

---

### GET /property-owner/tenants
Get all tenants linked to the authenticated property owner. Returns full joined data (user, details, address, names resolved). Returns an empty array if none exist.

**Query (all optional, combined with AND):**

| Param | Rule |
|---|---|
| `q` | Trimmed, max 100 chars, empty ignored. Case-insensitive substring match on `first_name last_name`, `first_name middle_name last_name`, `email`, `mobile_number` or `tenancy.property_name`. `%` and `_` match literally. |
| `status` | `active` \| `expiring` \| `ended` \| `none`, matching `tenancy.status`. `none` means `tenancy` is `null`. |
| `limit` | Integer 1–100. Turns on paging. |
| `offset` | Integer ≥ 0, default 0. Only used with `limit`. |

Order is always newest Ownership Link first (`linked_at DESC`, then `tenant_id`).

**Response without `limit`:** `{ status, data }`, the full matching list (unchanged for existing callers).
**Response with `limit`:** the Payment Ledger's paged shape, `{ "status": "AK", "data": [...], "total": 42, "limit": 10, "offset": 0 }`. `total` counts every match, not just this page. An `offset` past the end returns `data: []` with the correct `total`.

**Each row also includes:**

- `invite_pending` — boolean. `true` until the Tenant sets a password from their Invite; show a "Resend invite" action ([`POST .../invite`](#post-property-ownertenanttenantidinvite)) while it's `true`.
- `profile_photo_url` — string \| null. A signed `/files/view/<token>` URL valid for **1 hour**, usable directly as `<img src>`. `null` when there's no photo. If an image fails to load, refetch the list for fresh URLs.
- `tenancy` — object \| null. A summary of one Agreement with this owner: the tenant's active one, or else the most recently ended (`COALESCE(end_date, updated_at) DESC`). `null` if the tenant has never had an Agreement on this owner's Properties (show "No Agreement").

```json
"tenancy": {
  "status": "active | expiring | ended",
  "agreement_id": "uuid",
  "property_id": "uuid",
  "property_name": "string",
  "municipality": "string",
  "district": "string",
  "start_date": "YYYY-MM-DD",
  "end_date": "YYYY-MM-DD | null"
}
```

| `status` | Rule |
|---|---|
| `expiring` | Active and `end_date <= today + 30` (Kathmandu), including dates already passed. Same rule as the dashboard's `agreements.ending_within_30_days`. |
| `active` | Active, and no `end_date` or it is more than 30 days away. |
| `ended` | The tenant has no active Agreement with this owner. |

A tenant can hold at most one active Agreement (enforced by a unique index), so the summary never has to choose between two. The number of rows with status `active` or `expiring` always equals the dashboard's `tenants.active`.

---

### GET /property-owner/tenant/:tenantId
Get a single tenant (must be linked to requesting property owner). Includes `invite_pending`, `profile_photo_url` and `tenancy`, as described under [GET /property-owner/tenants](#get-property-ownertenants).

---

### PUT /property-owner/tenant/:tenantId/photo
Set or replace the tenant's profile photo. The previous file is deleted from storage. `404` if the tenant isn't linked to the caller.

**Form fields:** `photo` (single file, JPEG or PNG, max **2 MB**)

**Response:** `{ "status": "AK", "data": { "profile_photo_url": "<signed url, valid 1 hour>" } }`

**Errors** (`400`, validation envelope): `photo is required`, `photo must be a JPEG or PNG image`, `photo must be at most 2 MB`, `photo must be sent as a single file in the 'photo' field`.

The photo is separate from identity documents: it has no file category, doesn't appear in `/tenant/:tenantId/files`, and isn't affected by the one-file-per-category rule.

---

### DELETE /property-owner/tenant/:tenantId/photo
Remove the tenant's profile photo. Returns `200` even if there was no photo.

---

### PUT /property-owner/tenantDetails/:tenantId
Update tenant personal details. `mobile_number` cannot be changed.

**Body:** User details fields (same as POST /user details section).

---

### PUT /property-owner/tenantAddress/:tenantId
Update tenant address.

**Body:** Address fields (`country_id, province_id, district_id, municipality_id, ward_number, street_name, house_number, contact_number_1, contact_number_2, contact_address`)

---

### POST /property-owner/tenant/:tenantId/upload-files
Upload identity documents for a tenant. One file per category allowed.

**Form fields:** `files` (array, max 10 — only 1 allowed per category), `file_category_id` (integer)

---

### GET /property-owner/tenant/:tenantId/files
List all files for a tenant. Returns an empty array if none exist.

---

The `/file/:fileId` routes below reach only the tenant's **personal** Documents (the ones listed above). An Agreement document or receipt is `404` here; use its own route.

### GET /property-owner/tenant/:tenantId/file/:fileId
Get a specific file for a tenant.

---

### GET /property-owner/tenant/:tenantId/file/:fileId/view-url
Generate a short-lived signed URL for viewing a tenant's document directly in a browser or document viewer.

**Response:**
```json
{ "status": "AK", "data": { "url": "http://host/files/view/<token>" } }
```

The token is valid for **5 minutes**. Pass the URL directly to any viewer — no `Authorization` header required. See [`GET /files/view/:token`](#get-filesviewtoken-public) for serving details.

---

### PUT /property-owner/tenant/:tenantId/file/:fileId
Replace a tenant file.

**Form fields:** `files`, `file_category_id` (must be the file's current category, `404` otherwise)

---

### DELETE /property-owner/tenant/:tenantId/file/:fileId
Delete a tenant file and remove from disk.

---

### DELETE /property-owner/tenant/:tenantId
Delete tenant user record and all their uploaded files.

---

## Agreements (`/property-owner`)

**Auth:** `admin`, `property_owner`

An Agreement records a Tenant occupying a specific Property under agreed terms. Creating one requires the Tenant to already be linked to the property owner (see [Tenants](#tenants-property-owner)) — it does not create the link. A Property and a Tenant may each have at most one **active** agreement at a time; the API rejects a second one with `400`. Creating an agreement flips the property's `is_vacant` to `false`; ending one flips it back to `true`. Ending is an explicit action — an agreement's `end_date` passing does not end it automatically, and ending never removes the tenant's ownership link (they keep document access).

`agreement_duration_id` and `payment_period_id` reference the [Agreement Durations](#lookup-tables) and [Payment Periods](#lookup-tables) lookup tables. `advance_amount` (upfront rent, typically adjusted against future rent) is distinct from `security_deposit` (refundable, held against damage) and both may be set independently. `increment_duration_id` + `increment_percentage_id` (referencing [Increment Durations](#lookup-tables) / [Increment Percentages](#lookup-tables)) record an agreed rent-escalation clause. They must be provided together or not at all.

> ⚠️ **`rent_amount` means "rent at the start of the term", not "the current rent".** If increment terms are set, the actual rent for any later period is `rent_amount` compounded by `increment_percentage` once per `increment_duration`, and the frontend should **not** compute this itself — it's returned pre-computed, per period, as `rent_in_force` on the [Payment endpoints](#payments-property-owner) (the Ledger doesn't need it; the Statement does, one value per row), and per increment step as `rent_schedule` on the [single agreement](#get-property-owneragreementsagreementid). `agreement_duration_id`/`agreement_duration_in_years` is a separate, informational field and is never used to compute rent.

### POST /property-owner/tenant/:tenantId/agreement
Create an agreement between the authenticated property owner and this tenant.

**Body:**
```json
{
  "property_id": "uuid",
  "start_date": "date (YYYY-MM-DD)",
  "end_date": "date (optional — planned lease end; does not end the agreement on its own, and is not validated against agreement_duration_id)",
  "rent_amount": "number (max 15 digits)",
  "security_deposit": "number (optional, max 15 digits)",
  "advance_amount": "number (optional, max 15 digits)",
  "agreement_duration_id": "integer (FK -> agreement_duration)",
  "payment_period_id": "integer (FK -> payment_period)",
  "increment_duration_id": "integer (optional, FK -> increment_duration — must be set together with increment_percentage_id)",
  "increment_percentage_id": "integer (optional, FK -> increment_percentage — must be set together with increment_duration_id)"
}
```

**Fails if:** the tenant isn't linked to this owner (`404`), the property isn't owned by this owner (`404`), the property already has an active agreement (`400`), the tenant already has an active agreement (`400`), `end_date` isn't after `start_date` (`400`), or exactly one of `increment_duration_id`/`increment_percentage_id` is provided (`400`).

---

### GET /property-owner/agreements
List agreements across every property owned by the authenticated property owner. Returns an empty array if none match.

**Query** (all optional, AND-combined):
```
q               string, max 100. Case-insensitive match on property name, tenant first + last name,
                tenant mobile number, or agreement reference ("AGR-42", "#AGR-42" and "42" all match 42).
status          'active' | 'expiring' | 'ended'
ending_before   date (YYYY-MM-DD) — end_date < ending_before (exclusive). Agreements with no end_date never match.
property_id     uuid
tenant_id       uuid
sort            'newest' (default, created_at desc) | 'ending_soonest' (end_date asc, no end_date last)
                | 'rent_desc' (rent_in_force_today desc)
limit           integer 1–100. Turns on paging.
offset          integer >= 0, default 0. Only used with limit.
```

`expiring` means active with an `end_date` on or before today + 30 days (Kathmandu date). That includes active agreements whose `end_date` has **already passed**: ending is an explicit action, so those are still active and are the most urgent. It is the same rule as the dashboard's `agreements.ending_within_30_days` and each row's `is_expiring`, so the three always agree.

**Response:**
- **Without `limit`:** `{ "status": "AK", "data": [...] }` with every match.
- **With `limit`:** `{ "status": "AK", "data": [...], "total": 42, "limit": 20, "offset": 0 }`. `total` counts every match. An offset past the end returns `data: []` with the correct `total`.

**Each row:** the fields listed under [the single-agreement endpoint](#get-property-ownertenanttenantidagreementagreementid) (not the detail-only ones), including `rent_in_force_today` and `is_expiring`, plus:
- `property_type`, `municipality`, `district`.
- `tenant_profile_photo_url`: a signed URL, as on the tenants list, or `null`.

**Fails if:** a query param is out of range (`400` validation envelope), `ending_before` isn't `YYYY-MM-DD`, or `property_id`/`tenant_id` isn't a UUID (`400`).

---

### GET /property-owner/agreements/summary
Counters for the agreements page, since a paged list can't be counted in the browser.

```json
{
  "status": "AK",
  "data": {
    "period": { "from": "2026-10-01", "to": "2026-10-31" },
    "as_of": "2026-10-07",
    "total": 42,
    "added_this_month": 3,
    "active": 38,
    "ending_within_30_days": 4,
    "security_deposit_total": 12400000,
    "monthly_rent_roll": 1850000
  }
}
```

- `period`: the Gregorian month containing today in Kathmandu, same as the dashboard's. `added_this_month` counts agreements created in it, by Kathmandu date.
- `ending_within_30_days`: the `status=expiring` count. Equal to the dashboard's counter.
- `security_deposit_total`: the sum of `security_deposit` over active agreements. This is the deposit as agreed, not money confirmed received.
- `monthly_rent_roll`: `rent_in_force_today` over active agreements, each divided by the months in its payment period (quarterly ÷ 3, yearly ÷ 12).

---

### GET /property-owner/agreements/:agreementId
Get a single agreement by ID alone, for links that don't carry the tenant. The agreement's property must belong to the authenticated owner. Returns the same payload as [`GET .../tenant/:tenantId/agreement/:agreementId`](#get-property-ownertenanttenantidagreementagreementid).

**Fails if:** the agreement doesn't exist, belongs to another owner, or the ID isn't a UUID (`404` in all three cases).

---

### GET /property-owner/agreements/:agreementId/statement
The [Payment Statement](#get-property-ownertenanttenantidagreementagreementidstatement) by agreement ID alone, so a page can request it alongside the agreement detail instead of after it. Same payload and same `?fiscal_year=` as the tenant-scoped route, which stays.

**Fails if:** the agreement doesn't exist, belongs to another owner, or the ID isn't a UUID (`404` in all three cases, as for the detail above). `fiscal_year` not an integer or outside the seeded range (`400`).

---

### GET /property-owner/tenant/:tenantId/agreements
List all agreements (active and ended) between the authenticated property owner and this tenant, newest first, in the same row shape as `GET /property-owner/agreements`. Returns an empty array if none exist.

---

### GET /property-owner/tenant/:tenantId/agreement/:agreementId
Get a single agreement. Must belong to this owner and tenant.

**Response data fields** (also on every row of the list endpoints, which add a few more of their own): `agreement_id, agreement_reference, property_id, tenant_id, start_date, end_date, start_date_bs, end_date_bs, rent_amount, security_deposit, advance_amount, agreement_duration_id, agreement_duration_in_years, payment_period_id, payment_period, increment_duration_id, increment_duration_in_years, increment_percentage_id, increment_percentage, status, ended_at, created_at, updated_at, property_name, property_owner_id, tenant_first_name, tenant_last_name, tenant_mobile_number, rent_in_force_today, is_expiring`

**Single-agreement only:** `property_type, street_name, ward_number, municipality, district, province, tenant_email, tenant_profile_photo_url, owner_first_name, owner_last_name, created_by_name, updated_by_name, rent_schedule`

- `agreement_reference`: a human-readable number, returned as a string like `payment_reference`. Show it as `#AGR-<ref>`.
- `start_date_bs` / `end_date_bs`: `BsDate` (`{ bs_year, bs_month, month_name, day }`), same shape as the Payment endpoints. `null` when the AD date is null or past the seeded calendar.
- `ended_at`: when the agreement was actually ended (set by `PUT .../end`), or `null`. `end_date` is the planned lease end and can't tell you this.
- `tenant_profile_photo_url`: a signed URL, as on the tenants list, or `null`.
- `created_by_name` / `updated_by_name`: who created the agreement and who last changed it (today, only ending it changes it). Agreements created before these fields existed are attributed to the property owner.
- `rent_in_force_today`: a number. The rent for the period containing today (Kathmandu), exactly as the Statement prices that period. Before `start_date` it's `rent_amount`; after `end_date` (including ended agreements) it's the rent of the last period. Show this, not `rent_amount`, as the current rent.
- `is_expiring`: boolean. Active with an `end_date` on or before today + 30 days (Kathmandu) — the list's `status=expiring` rule, so a badge can show Active, Expiring or Ended.

**`rent_schedule`:** the rent over the whole term, one row per increment step. Use it for the escalation timeline instead of computing compounded rent.

```json
"rent_schedule": [
  {
    "index": 1,
    "start_date": "2024-01-15",
    "end_date": "2025-01-14",
    "start_date_bs": { "bs_year": 2080, "bs_month": 10, "month_name": "Magh", "day": 1 },
    "end_date_bs":   { "bs_year": 2081, "bs_month": 9,  "month_name": "Poush", "day": 30 },
    "rent_in_force": 45000,
    "current": false
  },
  { "index": 2, "start_date": "2025-01-15", "end_date": "2026-01-14", "...": "...", "rent_in_force": 49500, "current": true }
]
```

- A new row starts every `increment_duration_in_years` from `start_date`. Dates are inclusive.
- The term ends at `end_date`. Without one, it ends the day before `start_date + agreement_duration_in_years`. The last row is cut short at the term end.
- No increment terms gives one row at `rent_amount`.
- `rent_in_force` is a number, computed exactly like the Statement's `rent_in_force`, so the two always agree.
- A row's `start_date_bs`/`end_date_bs` is `null` past the seeded calendar (BS 2090).
- `current` is `true` on exactly one row: the one whose dates contain today (Kathmandu). Before the term it's the first row; after it, the last. Highlight it on the timeline instead of comparing dates in the browser. Note that an agreement with no `end_date` that has run past `agreement_duration_in_years` keeps compounding in `rent_in_force_today` (as the Statement does), while the schedule stops at the nominal term, so there the last row is `current` but its `rent_in_force` can be lower than `rent_in_force_today`.

> FK IDs and their resolved lookup values are both returned (e.g. `agreement_duration_id` + `agreement_duration_in_years`), same rationale as Properties — display values and pre-populate edit dropdowns without extra requests.

---

### PUT /property-owner/tenant/:tenantId/agreement/:agreementId/end
End an active agreement. Sets `status` to `ended`, sets `end_date` to today if not already set, records `ended_at`, and flips the property back to vacant.

**Fails if:** the agreement isn't found or doesn't belong to this owner/tenant (`404`), or it's already ended (`400`).

---

### Agreement documents

Documents that belong to the agreement rather than to the tenant, such as the signed lease. Categories come from [Agreement File Categories](#lookup-tables). A category can hold any number of files, so a contract can be uploaded page by page. Works on ended agreements too.

All four endpoints fail with `404` if the agreement doesn't exist, isn't on one of this owner's properties, or isn't this tenant's.

#### GET /property-owner/tenant/:tenantId/agreement/:agreementId/files
List the agreement's documents, newest first. Returns an empty array if there are none.

**Response data fields:** same as tenant files (`file_id, user_id, file_name, original_name, mimetype, file_size, file_path, upload_date, created_at, updated_at, ...`), plus `agreement_id, agreement_file_category_id, file_category_name, file_category_code`. `user_id` is the tenant.

#### POST /property-owner/tenant/:tenantId/agreement/:agreementId/files
Upload documents. `multipart/form-data`:
- `files`: 1 to 10 files (repeat the field). JPEG, PNG or PDF, up to 10 MB each.
- `agreement_file_category_id`: integer.

Returns the created files, in the list shape.

**Fails if:** no files are sent (`400`), `agreement_file_category_id` is missing or doesn't exist (`400`). A wrong file type, a file over 10 MB, or more than 10 files returns the validation envelope with `field: "files"`.

#### GET /property-owner/tenant/:tenantId/agreement/:agreementId/file/:fileId/view-url
A [Signed View URL](#get-filesviewtoken-public) for one document: `{ "url": "..." }`. **Fails if:** the file isn't on this agreement (`404`).

#### DELETE /property-owner/tenant/:tenantId/agreement/:agreementId/file/:fileId
Delete one document. **Fails if:** the file isn't on this agreement (`404`).

---

## Payments (`/property-owner`)

**Auth:** `admin`, `property_owner`

A Payment records money a Property Owner has **already received** from a Tenant against a specific Agreement — this API does not move money, integrate a payment gateway, or hold anything in escrow. It always belongs to exactly one Agreement; Property and Tenant are derived through it, never sent independently. A Payment can be recorded against an Agreement that has since **ended** — arrears from before move-out are still collectible. Payments are freely editable and deletable (no approval workflow, no `pending`/`verified` status) since only the owner who owns the Agreement can write them.

Every Payment has exactly one **Purpose** (`payment_purpose_id`, see [Payment Purposes](#lookup-tables)) and one **Method** (`payment_method_id`, see [Payment Methods](#lookup-tables)). Money covering two purposes is always two Payments — there are no line items within one.

**The two dates, and why there are two:** `paid_on` is when the money changed hands. `covers_period_start` is which rent period it settles — required only when `payment_purpose_id` is **Rent** (seeded id `1`), and forbidden for every other purpose. Rent is routinely paid early or late, so these differ often. `covers_period_start` must land exactly on the Agreement's period grid (`start_date` + N × `payment_period`, N ≥ 0) and within the Agreement's term — the API rejects anything off-grid with `400`, on purpose, so a typo doesn't silently create an unpaid period nothing ever resolves. Advance and security-deposit Payments are recorded against the Agreement as a whole, not tied to a period — they have no `covers_period_start` and are not drawn down against future rent by this API.

**Ledger vs. Statement — read this before building either screen.** They filter/sort on **different dates** and will legitimately disagree whenever rent is paid late:
- The **Ledger** (`GET /property-owner/payments`) is a cash-flow view across every Agreement the owner has, filtered and sorted on `paid_on` — "what came in, and when."
- The **Statement** (`GET .../agreement/:agreementId/statement`) is a single Agreement's obligations view, organized by `covers_period_start` — "was this period settled." It's where **Arrears** and **Rent In Force** (the real, already-compounded rent for a given period — see the ⚠️ note in [Agreements](#agreements-property-owner)) live.

A rent Payment recorded for a *future* period (paid ahead) shows up on the Ledger immediately but **not** on the Statement until that period is actually due — this is intentional, not a bug.

### POST /property-owner/tenant/:tenantId/agreement/:agreementId/payment
Record a Payment against this Agreement.

**Body:**
```json
{
  "payment_purpose_id": "integer (FK -> payment_purpose)",
  "payment_method_id": "integer (FK -> payment_method)",
  "amount": "number, > 0 (max 15 digits)",
  "paid_on": "date (YYYY-MM-DD), must not be in the future",
  "covers_period_start": "date (YYYY-MM-DD) — required if payment_purpose_id is Rent (1), forbidden otherwise; must fall exactly on the Agreement's period grid",
  "remarks": "string (optional, max 255)"
}
```
**Response:** `{ status, message, data: payment }`, same field shape as [GET .../payments](#get-property-ownertenanttenantidagreementagreementidpayments) below (a single object, not a list).

**Fails if:** the agreement isn't found or doesn't belong to this owner/tenant (`404`), `amount <= 0` (`400`), `covers_period_start` is missing/present when it shouldn't be (`400`), or `covers_period_start` isn't a valid period boundary for this Agreement (`400`).

---

### POST /property-owner/tenant/:tenantId/agreement/:agreementId/payments/bulk
Record one lump sum that covers several rent periods. The API splits it into one rent Payment per period and saves them all together or not at all.

**Body:**
```json
{
  "amount": "number, > 0, at most 2 decimal places (max 15 digits) — the whole sum received",
  "paid_on": "date (YYYY-MM-DD), must not be in the future",
  "payment_method_id": "integer (FK -> payment_method)",
  "covers_period_start": "date (YYYY-MM-DD) — the first rent period to cover; must fall exactly on the Agreement's period grid",
  "remarks": "string (optional, max 255) — saved unchanged on every Payment created; if blank, see Generated remark below"
}
```
There is no `payment_purpose_id`: every Payment created is Rent.

**How the money is split:** starting at `covers_period_start`, each period gets the smaller of the money left and what it still owes at its Rent In Force. A partly paid period is topped up, later periods already paid are skipped, and the last period funded may be left partly paid. The Payments add up to exactly `amount`. For example, 60,000 at 25,000 a month gives 25,000, 25,000 and 10,000. One request can cover overdue and future periods together.

**The last period that can receive money:**

| Agreement | Last period |
|---|---|
| Active, within its term | the last one starting within the term (`end_date`, or `start_date` plus the declared duration) |
| Active, no `end_date`, past its declared duration | the last one that has fallen due |
| Ended | the last one that has fallen due, never past `end_date` |

**Response:** `{ status, message, data: [payment, ...] }`: the created Payments ordered by `covers_period_start`, each the same shape as the single-payment POST response. From then on they are ordinary, separate Payments: edit or delete each on its own.

**Generated remark:** when `remarks` is blank and more than one Payment is created, each gets the same generated remark saying which periods were paid together. If only one is created, `remarks` stays `null`.

| When | Example |
|---|---|
| Monthly Agreement, every period starting within 3 days of the first of a BS month | `Paid together for Bhadra 2083 and Asoj 2083` |
| Three or more such months in a row | `Paid together for Bhadra 2083 to Kartik 2083` |
| An already paid period was skipped in between | `Paid together for Bhadra 2083 to Kartik 2083, Poush 2083 and Magh 2083` |
| Any other Agreement or start day: BS dates, first day to last | `Paid together for 1 Bhadra 2083 to 4 Falgun 2083` |
| Any of those dates is past the seeded BS calendar: Gregorian dates | `Paid together for 2034-01-25 to 2034-04-24` |
| It would be longer than 255 characters | `Paid together for 24 periods from Magh 2078 to Mangsir 2082` |

It is text for people to read, and a snapshot: editing or deleting one of the Payments doesn't change the others' remarks. Don't parse it, and don't use it to rebuild the group; the wording may change.

**Receipts:** upload the Payment Receipt to the **first** Payment in `data`, as a second request to [`POST .../payment/:paymentId/receipts`](#payment-receipts).

**Fails if** (nothing is saved): the agreement isn't found or doesn't belong to this owner/tenant (`404`); a field is missing or invalid, including an `amount` of zero or less or with more than 2 decimal places (`400`, the validation envelope); or, as `400` with a `message`:
- `covers_period_start` isn't a period boundary for this Agreement, or is after the last period that can receive money
- the period starting on `covers_period_start` is already fully paid. This also stops a double-click or retry from paying the following periods, **except** when the first request left its starting period only partly paid, so still disable the button while submitting
- `amount` is more than the periods from `covers_period_start` on still owe; the message states the most that can be recorded

---

### PUT /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId
Update a Payment. Same body and validation as POST — this is a full replace, not a partial patch; send every field. `agreement_id` cannot be changed (it's not in the body).

---

### DELETE /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId
Delete a Payment. No confirmation step, no soft-delete — this is permanent. Its [receipts](#payment-receipts) are deleted with it, files included. **Response:** `{ status, message, data: payment }` (the now-deleted row).

---

### GET /property-owner/tenant/:tenantId/agreement/:agreementId/payments
List every Payment recorded against this Agreement, most recent `paid_on` first. Returns `200` with `data: []` if none exist (see [Conventions](#conventions)).

**Response data fields (per Payment):** `payment_id, payment_reference, agreement_id, payment_purpose_id, payment_purpose, payment_method_id, payment_method, amount, paid_on, covers_period_start, remarks, created_at, updated_at, receipt_count`, plus the period/BS fields below.

`receipt_count` is the number of [receipts](#payment-receipts) attached (an integer, `0` when none) — enough to show a paperclip without fetching the list. Like the period/BS fields, it's on this list, the single-payment GET and every Ledger row, not on POST/PUT/DELETE responses.

**Period and BS fields** (on this list, the single-payment GET and every Ledger row; not on POST/PUT/DELETE responses):

| Field | Type | Meaning |
|---|---|---|
| `covers_period_end` | `YYYY-MM-DD \| null` | Last day (inclusive) of the rent period this Payment settles: the day before the Agreement's next period boundary, capped at its `end_date`. `null` when `covers_period_start` is `null` (any purpose other than rent). Same period grid as the Statement. |
| `covers_period_start_bs` | BS date \| `null` | `null` when `covers_period_start` is `null` or past the seeded calendar. |
| `covers_period_end_bs` | BS date \| `null` | Same as above. |
| `paid_on_bs` | BS date \| `null` | `null` only when `paid_on` is past the seeded calendar. |

A BS date is `{ bs_year, bs_month, month_name, day }`, as everywhere else.

---

### GET /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId
Get a single Payment. Same field shape as the list above.

---

### Payment receipts

Proof of payment for one Payment: a photo or scan of the cash receipt, cheque or bank slip, kept in case the tenant later disputes it. Stored like [Agreement documents](#agreement-documents) (owned by the tenant, `user_id` is the tenant) but with no category. Works on Payments against ended Agreements too.

Recording a Payment with receipts is two requests: `POST .../payment`, then `POST .../payment/:paymentId/receipts` with the returned `payment_id`. They aren't one transaction — if the upload fails, the Payment still exists; retry the upload alone.

All four endpoints fail with `404` if the agreement isn't this owner's and this tenant's, or the Payment doesn't exist or isn't on this agreement.

#### GET /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipts
List the Payment's receipts, newest first. Returns `data: []` if there are none.

**Response data fields:** `file_id, user_id, payment_id, file_name, original_name, mimetype, file_size, file_path, upload_date, created_at, updated_at`.

#### POST /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipts
Upload receipts. `multipart/form-data`, field `files`: 1 to 5 files (repeat the field). JPEG, PNG or PDF, up to **5 MB** each.

Returns the created receipts, in the list shape.

**Fails if:** no files are sent (`400`). A wrong file type, a file over 5 MB, or more than 5 files returns the validation envelope with `field: "files"`.

#### GET /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipt/:fileId/view-url
A [Signed View URL](#get-filesviewtoken-public) for one receipt: `{ "url": "..." }`, valid for **5 minutes**, the same as Agreement documents. **Fails if:** the file isn't on this Payment (`404`).

#### DELETE /property-owner/tenant/:tenantId/agreement/:agreementId/payment/:paymentId/receipt/:fileId
Delete one receipt, file and row. **Fails if:** the file isn't on this Payment (`404`).

---

### GET /property-owner/tenant/:tenantId/agreement/:agreementId/statement
The Payment Statement for one Agreement, one Fiscal Year — see the Ledger vs. Statement note above before using this.

**Query:** `?fiscal_year=<integer, optional>` — the **opening** BS year of the Fiscal Year, e.g. `2080` means FY 2080/81 (Shrawan 2080 – Ashad 2081). Defaults to `fiscal_years[0]` if omitted: the Fiscal Year of the Agreement's last relevant day (see `fiscal_years` below). For an active Agreement that's the current Fiscal Year; an ended one opens on the year it ended, a future-dated one on the year it starts. An explicit year outside `fiscal_years` is still accepted and returns no periods. Returns `400` with a clear message if the requested year falls outside the seeded BS calendar range (currently BS 2000–2090, roughly AD 1943–2034).

**Response:**
```json
{
  "status": "AK",
  "data": {
    "agreement": {
      "agreement_id": "uuid", "property_id": "uuid", "property_name": "string",
      "tenant_id": "uuid", "tenant_name": "string | null",
      "start_date": "YYYY-MM-DD", "end_date": "YYYY-MM-DD | null",
      "rent_amount": "number", "security_deposit": "number | null", "advance_amount": "number | null",
      "payment_period": "string", "status": "'active' | 'ended'"
    },
    "fiscal_year": "integer",
    "fiscal_year_range": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" },
    "statement_date": "YYYY-MM-DD",
    "statement_date_bs": { "bs_year": "integer", "bs_month": "integer", "month_name": "string", "day": "integer" },
    "periods": [
      {
        "period_start": "YYYY-MM-DD",
        "period_start_bs": { "bs_year": "integer", "bs_month": "integer", "month_name": "string", "day": "integer" },
        "rent_in_force": "number",
        "paid_amount": "number",
        "status": "'paid' | 'partial' | 'unpaid'",
        "payments": [{
          "payment_id": "uuid", "payment_reference": "string", "amount": "number", "paid_on": "YYYY-MM-DD",
          "paid_on_bs": { "bs_year": "integer", "bs_month": "integer", "month_name": "string", "day": "integer" },
          "payment_method_id": "integer", "payment_method": "string", "remarks": "string | null",
          "receipt_count": "integer"
        }]
      }
    ],
    "arrears": "number",
    "lifetime_arrears": "number",
    "remaining_contract_rent": "number | null",
    "remaining_periods": "integer | null",
    "fiscal_years": "integer[]"
  }
}
```

> Unlike every other Payment endpoint, every numeric field inside `data` here — `agreement.rent_amount`, `rent_in_force`, `paid_amount`, `arrears`, `lifetime_arrears`, `remaining_contract_rent`, the `payments[].amount` — is a real JSON **number**, already parsed server-side. Don't re-`parseFloat` them; do for everything else in this API.

`periods` contains **one row per rent period that has come due** (`period_start <= today`, Kathmandu date), oldest first, within the requested Fiscal Year. Periods not yet due are omitted entirely, even if already paid ahead — see the note above. A row's `payments` array can hold more than one entry when a period was settled by multiple partial Payments; it's ordered newest `paid_on` first, ties broken by `created_at` descending (the Ledger's order). Each entry carries what a transaction table needs, so there's no need to fetch the Agreement's payment list: `paid_on_bs` (`null` only past the seeded calendar), `payment_method_id`/`payment_method`, `remarks`, and `receipt_count` (as on Ledger rows). `arrears` is the sum, across every row shown, of `max(0, rent_in_force - paid_amount)` — it only ever reflects periods that have already come due, never scheduled future rent.

> ⚠️ `arrears` here is **Fiscal-Year-scoped**: it only counts periods inside the requested FY. Unpaid periods from an earlier FY are not in it. For "everything owed on this Agreement right now" use **`lifetime_arrears`**: every period from `start_date` through today (capped at `end_date`), the same whatever `fiscal_year` you ask for. It equals the Agreement's `outstanding` on [`GET /property-owner/arrears`](#get-property-ownerarrears) (or `0` when it isn't listed there), for active and **ended** Agreements alike — pre-move-out arrears stay collectible. All three use the same per-period calculation.

**`remaining_contract_rent`** is the rent still to come under the Agreement: the sum, over every period of the term with `period_start` **after** today (Kathmandu date) and on or before the term end, of `max(0, rent_in_force - paid_amount)`. Each period is priced as the Statement prices it (escalation included), and rent paid ahead (a rent Payment whose `covers_period_start` is that period) reduces it, so it means "still to collect". The term ends on `end_date`, or, without one, the day before `start_date + agreement_duration_in_years` (as in `rent_schedule`). The period containing today is already due, so it's in `lifetime_arrears`, never here: no period counts in both. **`remaining_periods`** counts the periods that contribute to it, i.e. remaining periods not fully paid ahead. Like `lifetime_arrears`, both are the same whatever `fiscal_year` you ask for.

`null` and `0` mean different things. **`0`**: nothing left to collect (the Agreement is `ended`, its `end_date` is today or past, or every remaining period is paid ahead). **`null`**: the Agreement is active with no `end_date` and is past its nominal term, so rent keeps accruing with no defined end; show nothing rather than a figure.

**`fiscal_years`** lists the Fiscal Years worth offering in a year picker: every year in which a rent period can have come due, newest first, consecutive, never empty. Each entry is an opening BS year, the same convention as `fiscal_year` (`2080` = FY 2080/81). It runs from the FY containing `start_date` to the FY containing the Agreement's last relevant day, which is `min(today, end_date)`, or today when there's no `end_date` (Kathmandu date). That is the window `lifetime_arrears` uses. A future-dated Agreement lists only the FY containing `start_date`. The list is clamped to the seeded BS calendar, so every listed year can be requested without a `400`. Like `lifetime_arrears`, it's the same whatever `fiscal_year` you ask for. Use it as-is; don't derive Fiscal Years in the browser.

---

### GET /property-owner/payments
The Ledger — every Payment across every Agreement the authenticated owner has, filtered and sorted on `paid_on` (not `covers_period_start` — see the note above). Paginated, unlike the rest of this API.

**Query:**
```
property_id   uuid, optional
tenant_id     uuid, optional
from          date (YYYY-MM-DD), optional — paid_on >= from
to            date (YYYY-MM-DD), optional — paid_on <= to
limit         integer, optional, default 25, max 100 — ignored if all=true
offset        integer, optional, default 0 — ignored if all=true
all           "true", optional — return every matching row (hard-capped at 5000), no pagination envelope
```

**Order:** always `paid_on` descending, ties broken by `created_at` and then `payment_reference`, both descending, so `?limit=5` is "the 5 most recently received payments". This is guaranteed; there is no `sort` parameter.

**Response (paginated, default):** `{ status: "AK", data: [payment...], total, limit, offset }` — `total` is the full matching count, not just this page's length.

**Response (`all=true`):** `{ status: "AK", data: [payment...] }` — no `total`/`limit`/`offset`. Meant for building a CSV client-side; there is no server-side file export endpoint.

**Response data fields (per row):** everything listed under [GET .../payments](#get-property-ownertenanttenantidagreementagreementidpayments) above — including `covers_period_end`, `covers_period_start_bs`, `covers_period_end_bs` and `paid_on_bs` — plus `property_id, tenant_id, property_name, tenant_first_name, tenant_last_name` (the last two `null` if the tenant has no `user_details` row yet). Label a rent row by its period (`covers_period_start` – `covers_period_end`), not by the Gregorian month it starts in: periods follow the Agreement's own schedule and quarterly/yearly ones span several months.

**Fails if:** `from`/`to` isn't `YYYY-MM-DD` (`400`).

---

### GET /property-owner/payments/summary
Total rent collected + a monthly breakdown, scoped by the **same filters** as the Ledger above (`property_id`, `tenant_id`, `from`, `to`) — pass the same query params the Ledger table is currently filtered by so the two stay in sync on screen. Rent-purpose Payments only; deposits/advances/utilities/maintenance are excluded from the total.

**Query:** same `property_id` / `tenant_id` / `from` / `to` as the Ledger. If **both** `from` and `to` are omitted, defaults to the current Fiscal Year (not all-time) — pass explicit dates for an all-time total.
```
trend_months   integer 1–24, optional — when present, the response includes `trend`
```

**Response:**
```json
{
  "status": "AK",
  "data": {
    "total_rent_collected": "number",
    "from": "YYYY-MM-DD",
    "to": "YYYY-MM-DD",
    "monthly": [{ "month": "YYYY-MM (Gregorian)", "total": "number" }],
    "trend": [{ "month": "YYYY-MM (Gregorian)", "total": "number" }],
    "by_purpose": [{ "payment_purpose_id": "integer", "payment_purpose": "string", "total": "number" }]
  }
}
```

> `from`/`to` in the response are always the *effective* window actually used, both always present as `YYYY-MM-DD`, so the frontend can label the card without recomputing anything:
>
> | Request | `from` | `to` |
> |---|---|---|
> | neither | FY start | FY end |
> | both | as sent | as sent |
> | `from` only | as sent | today, or the latest rent `paid_on` in scope if later |
> | `to` only | the earliest rent `paid_on` in scope, or `to` itself if there is none | as sent |
>
> "In scope" means under `property_id`/`tenant_id` and the sent bound, rent only (same basis as `monthly`).

**`monthly`** is rent only, grouped by Gregorian month of `paid_on` (the Ledger's side, not BS). `month` is **always** `YYYY-MM` — that format is part of the contract. The series is **zero-filled**: every month from `from` through `to` is present, oldest first, with `total: 0` where nothing was collected — except that it never extends past the current month, since a future month hasn't been collected yet (the default FY window runs to next Ashad). If only one of `from`/`to` is given, the open end is the first/last month that has a payment.

**`trend`** is only present when `trend_months` is sent. It has exactly `trend_months` entries, oldest first, zero-filled, on the same basis as `monthly` (rent only, Gregorian month of `paid_on`, same `property_id`/`tenant_id`). It **ignores `from`**, so a sparkline keeps its full length even early in a Fiscal Year. The last entry is the month of the effective `to`, but never later than the current month (unless a rent payment is dated later), so with the default FY window it ends at the current month. `monthly`, `total_rent_collected` and `by_purpose` are unaffected. **Fails if:** `trend_months` isn't an integer from 1 to 24 (`400`).

**`by_purpose`** is every Payment Purpose — **all purposes, not just rent** — with its total under the same filters, ordered by `payment_purpose_id`. Purposes with nothing collected are included with `total: 0`, so a chart legend stays stable across windows. `total_rent_collected` equals the Rent row's `total`.

---

### GET /property-owner/arrears
**Auth:** `admin`, `property_owner`. Scoped to the caller's own Agreements, so an admin sees their own (empty) portfolio.

Portfolio Arrears — everything owed as of today across **all** the owner's Agreements, active and ended, over each Agreement's whole life (not one Fiscal Year — see the ⚠️ under the [Statement](#get-property-ownertenanttenantidagreementagreementidstatement)). Uses the Statement's per-period calculation: every rent period from the Agreement's `start_date` up to today, priced at its Rent In Force, minus rent Payments whose `covers_period_start` is that period.

**Query:** `property_id` (uuid, optional), `tenant_id` (uuid, optional).

**Response:**
```json
{
  "status": "AK",
  "data": {
    "as_of": "YYYY-MM-DD (Kathmandu date)",
    "total_outstanding": "number",
    "overdue_count": "integer",
    "items": [
      {
        "agreement_id": "uuid", "property_id": "uuid", "property_name": "string",
        "tenant_id": "uuid", "tenant_first_name": "string | null", "tenant_last_name": "string | null",
        "agreement_status": "'active' | 'ended'",
        "rent_amount": "number — the Agreement's starting rent",
        "rent_in_force": "number — the rent of the period containing today (Kathmandu), as rent_in_force_today on agreements; for an ended Agreement, the rent of its last period",
        "periods_behind": "integer — rent periods with anything unpaid",
        "months_behind": "integer — periods_behind × months per period (a quarterly agreement 1 period behind is 3)",
        "oldest_unpaid_period": "YYYY-MM-DD",
        "outstanding": "number"
      }
    ]
  }
}
```

- Only Agreements with something outstanding appear. `items` are sorted by `outstanding`, largest first. `overdue_count` is `items.length`, and `total_outstanding` is the sum of `outstanding`.
- `rent_in_force` takes a rent increment from the day it starts. (Earlier builds applied it from the 1st of that month for active Agreements, so in the days before an increment it could read higher than `rent_in_force_today` on the same Agreement.)
- A partially paid period counts as a whole period in `periods_behind`/`months_behind`. Only its unpaid remainder counts toward `outstanding`.
- **Ended Agreements are included.** Ending an Agreement doesn't forgive what the Tenant still owes, and Payments against it are still accepted, so a former Tenant's unpaid rent stays here until paid. Their periods stop at `end_date`. Use `agreement_status` to label them (e.g. "former tenant"). (Earlier builds listed active Agreements only, so `total_outstanding` can be higher than before for the same data.)
- Nothing overdue → `200` with `total_outstanding: 0, overdue_count: 0, items: []`.

**Fails if:** `property_id`/`tenant_id` isn't a UUID (`400`).

---

## Tenant portal (`/tenant`)

A signed-in Tenant's own records, read-only. Every route is `tenant`-only: any other role gets `403`. Each route reuses the owner payload for the same record, so the FE can share its views.

- **Scoped to the caller.** A Tenant owns the Agreements they are the Tenant on, and what hangs off them. An Agreement that isn't theirs, or a malformed id, is `404`, as on owner routes.
- **Ended Agreements stay visible**, including their Arrears: the Ownership Link outlives Agreements.
- `created_by_name` / `updated_by_name` are present and always `null`.

### GET /tenant/agreements
The caller's Agreements: active first, then by `COALESCE(ended_at, end_date, updated_at)` descending. Same row shape as [`GET /property-owner/agreements`](#get-property-owneragreements). Not paged: `{ "status": "AK", "data": [...] }`, `data: []` if none.

---

### GET /tenant/agreement/:agreementId
The single-agreement payload of [`GET /property-owner/tenant/:tenantId/agreement/:agreementId`](#get-property-ownertenanttenantidagreementagreementid), including `rent_schedule`, with `created_by_name`/`updated_by_name` set to `null`, plus the **Next Due Date**:

```json
"next_due_date": "2026-11-15",
"next_due_date_bs": { "bs_year": 2083, "bs_month": 7, "month_name": "Kartik", "day": 29 },
"next_due_rent": 49500
```

- The first rent period that starts **after** today (Kathmandu), within the term, that isn't fully paid. Periods paid ahead are skipped; a partly paid one still counts. Only rent Payments settle a period: an advance, for example, has no effect. A period falls due on its first day, so on a period's first day a later one is shown. Overdue periods are never shown here; they are Arrears.
- Before `start_date`: the first period not fully paid. Ended, or no period left in the term that isn't fully paid (the term ends at `end_date`, or without one at `start_date + agreement_duration_in_years`): all three `null`.
- `next_due_rent` is a number: that period's Rent In Force, as the Statement prices it. It is the full rent even when the period is partly paid.
- `next_due_date_bs` is `null` past the seeded calendar.

**Fails if:** the agreement isn't the caller's, doesn't exist, or the ID isn't a UUID (`404`).

---

### GET /tenant/agreement/:agreementId/statement
The [Payment Statement](#get-property-ownertenanttenantidagreementagreementidstatement), identical to the owner's, with the same `?fiscal_year=` and defaulting.

**Fails if:** as the detail above (`404`). `fiscal_year` not an integer or outside the seeded range (`400`).

---

### GET /tenant/agreement/:agreementId/payments
Every Payment on the Agreement: the same rows, order and fields as [`GET /property-owner/tenant/:tenantId/agreement/:agreementId/payments`](#get-property-ownertenanttenantidagreementagreementidpayments). `data: []` if none.

**Fails if:** as the detail above (`404`).

---

### GET /tenant/agreement/:agreementId/payment/:paymentId/receipts
The Payment's receipts, the same as [the owner's list](#get-property-ownertenanttenantidagreementagreementidpaymentpaymentidreceipts). `data: []` if none.

**Fails if:** the Agreement isn't the caller's, or the Payment doesn't exist or isn't on this Agreement (`404`).

---

### GET /tenant/agreement/:agreementId/payment/:paymentId/receipt/:fileId/view-url
A [Signed View URL](#get-filesviewtoken-public) for one receipt: `{ "url": "..." }`, valid for 5 minutes, as the owner's.

**Fails if:** as the receipts list, or the file isn't a receipt on this Payment (`404`).

---

### GET /tenant/agreement/:agreementId/files
The Agreement Documents, the same as [the owner's list](#get-property-ownertenanttenantidagreementagreementidfiles). `data: []` if none.

**Fails if:** as the detail above (`404`).

---

### GET /tenant/agreement/:agreementId/file/:fileId/view-url
A [Signed View URL](#get-filesviewtoken-public) for one Agreement Document: `{ "url": "..." }`, as the owner's.

**Fails if:** the Agreement isn't the caller's, or the file isn't a Document on this Agreement (a receipt or another Agreement's Document is `404`).

---

The routes below are about the Tenant themselves rather than an Agreement. Where they need "the" Property Owner and the Tenant has several Ownership Links, they use the owner of the first Agreement in [`GET /tenant/agreements`](#get-tenantagreements) order, or, with no Agreement, the most recently linked owner.

### GET /tenant/files
The caller's personal Documents: the same rows as [`GET /property-owner/tenant/:tenantId/files`](#get-property-ownertenanttenantidfiles), newest first, `data: []` if none. Agreement Documents and Payment Receipts aren't listed here.

`GET /user/files` (no filters) returns exactly the same rows for a Tenant, so either can be used.

---

### GET /tenant/file/:fileId/view-url
A Signed View URL for one of the caller's personal Documents, as [`GET /property-owner/tenant/:tenantId/file/:fileId/view-url`](#get-property-ownertenanttenantidfilefileidview-url): `{ "status": "AK", "data": { "url": "http://host/files/view/<token>" } }`, valid **5 minutes**.

**Fails if:** the file isn't one of the caller's personal Documents (another Tenant's, or an Agreement Document or receipt), doesn't exist, or the ID isn't a UUID (`404`).

---

### GET /tenant/profile
The [`GET /property-owner/tenant/:tenantId`](#get-property-ownertenanttenantid) payload for the caller, as one of their linked Property Owners sees it (so `tenancy` and `associated_property_owner` are that owner's): the owner chosen above if they are still linked, otherwise the most recently linked owner. (So it can differ from `GET /tenant/owner` when the first Agreement's owner is no longer linked.) It includes `invite_pending` and `profile_photo_url`, plus:

```json
"password_last_changed": "2025-03-10T08:30:00.000Z",
"password_expires_on": "2026-03-10T08:30:00.000Z"
```

`password_expires_on` is `password_last_changed` + 1 year, the rule login applies. Both are `null` when the password has never been recorded as changed; login treats that as already expired (`403 PASSWORD_EXPIRED`).

**Fails if:** the caller has no Ownership Link (`404`).

---

### GET /tenant/owner
The Property Owner's contact card, exactly these keys:

```json
{
  "status": "AK",
  "data": {
    "first_name": "Sita",
    "last_name": "Sharma",
    "profile_photo_url": "http://host/files/view/<token>",
    "mobile_number": "9800000001",
    "email": "sita@example.com"
  }
}
```

`profile_photo_url` is a Signed View URL (valid 1 hour), or `null` without a photo. The owner is chosen as described above.

**Fails if:** the caller has no Agreement and no Ownership Link (`404`).

---

## Dashboard (`/property-owner`)

**Auth:** `admin`, `property_owner`. Every figure is scoped to the caller's own portfolio, so an admin sees their own (empty) one.

### GET /property-owner/dashboard
Portfolio Overview counters in one request, so you don't have to download every list to count it.

**Response:**
```json
{
  "status": "AK",
  "data": {
    "period": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" },
    "properties": { "total": 24, "leased": 22, "vacant": 2, "added_this_month": 2 },
    "tenants": { "active": 22, "added_this_month": 3 },
    "agreements": { "active": 22, "ending_within_30_days": 3 },
    "revenue": { "current_month": 142500, "previous_month": 127200 }
  }
}
```

- `period` is the Gregorian month containing today (Kathmandu). "This month" everywhere below means this period.
- `properties.leased` counts `is_vacant = false`, and `leased + vacant = total` always. `added_this_month` counts properties whose `created_at` falls in `period`, using the Kathmandu calendar date.
- `tenants.active` is **distinct tenants holding an active Agreement**. It is **not** the length of `GET /property-owner/tenants`, which also lists linked tenants with no current Agreement. It does equal the number of those rows whose `tenancy.status` is `active` or `expiring`.
- `tenants.added_this_month` counts tenants whose Ownership Link was created in `period` (Kathmandu date), whether or not they have an Agreement yet. It is **not** the change in `tenants.active`, so label it "new", not "active".
- `agreements.ending_within_30_days` counts active Agreements with `end_date <= today + 30`, including ones whose `end_date` has already passed. It matches `GET /property-owner/agreements?status=active&ending_before=<today + 31>`.
- `revenue.*` is rent collected by `paid_on` month, on the same basis as `/payments/summary`'s `total_rent_collected`. `previous_month` is the calendar month before `period`.
- A new owner gets `200` with every counter `0`.

---

### GET /property-owner/activity
The owner's activity feed, newest first. It is recorded when each change happens rather than reconstructed from `updated_at`, so an Agreement ending shows at the moment it ended and deletions stay visible (ADR-0008).

**Query:** `limit` (integer, default 10, max 50), `cursor` (optional — pass the previous response's `next_cursor` unchanged).

**Response:**
```json
{
  "status": "AK",
  "data": [
    {
      "event_id": "uuid",
      "type": "agreement.ended",
      "occurred_at": "2026-09-28T09:12:44.001Z",
      "subject": { "kind": "agreement", "id": "uuid" },
      "context": { "property_name": "string | null", "tenant_name": "string | null", "amount": "number | null" }
    }
  ],
  "next_cursor": "opaque string | null"
}
```

**`type`:** `property.created`, `property.deleted`, `tenant.linked`, `tenant.unlinked`, `agreement.created`, `agreement.ended`, `payment.recorded`, `payment.updated`, `payment.deleted`. `subject.kind` is one of `property`, `tenant`, `agreement`, `payment`.

- `context` is a snapshot taken when the event happened, so it renders without extra lookups and still renders after the subject is deleted. `subject.id` may point to a record that no longer exists, so don't assume it can be fetched. All three `context` keys are always present, with `null` where they don't apply (`amount` is only set for `payment.*`).
- `tenant.unlinked` is emitted when a tenant is deleted. Deleting a tenant also removes their Agreements and Payments, and those removals are **not** emitted individually.
- `next_cursor` is `null` on the last page. The cursor is opaque, so don't parse or build one yourself. A malformed cursor returns `400`.
- Events that happened before this feature shipped were backfilled from existing records. Deletions from before then can't be recovered.

---

## Admin — Property Owners (`/admin/property-owners`)

**Auth:** `admin` only

All endpoints in this section return `404` (not an empty array) when there's nothing to return.

### GET /admin/property-owners
List all property owners. Supports `?mobile_number=` and `?property_owner_id=` query filters.

### GET /admin/property-owners/documents
List all property owner documents.

### Identity Review

An admin's verdict on a Property Owner's identity (see [GLOSSARY](GLOSSARY.md)): `identity_status` is `"unreviewed"` until an admin reviews them, then `"verified"` or `"rejected"`. Unrelated to `is_verified`, which is email verification only. It gates nothing yet. Unlike the two endpoints above, these return `200` with `data: []` when empty, include owners who haven't filled in a profile (their name fields are `null`), and answer `404` for an ID that isn't a Property Owner's.

#### GET /admin/property-owners/identity-reviews
Every Property Owner, newest first.

**Response:**
```json
{
  "status": "AK",
  "data": [
    {
      "user_id": "uuid",
      "email": "string",
      "first_name": "string | null",
      "middle_name": "string | null",
      "last_name": "string | null",
      "mobile_number": "string | null",
      "is_verified": true,
      "is_active": true,
      "created_at": "2026-10-17T09:12:44.120Z",
      "has_profile": true,
      "document_count": 2,
      "identity_status": "unreviewed",
      "reviewed_at": null
    }
  ]
}
```

#### GET /admin/property-owners/:userId/identity-review
What a reviewer reads: `{ owner, documents, review }`.

- `owner`: the list row above plus `details` — the profile and address with lookup names (`gender`, `birth_district`, `citizenship_issue_district`, `province`, `address_district`, `municipality`, …) — or `details: null` without a profile.
- `documents`: the owner's personal Documents, newest first: `{ file_id, file_category_name, original_name, mimetype, file_size, upload_date }`. Open one with the view-url endpoint below.
- `review`: `{ status, rejection_reason, reviewed_at, reviewed_by_email }`; all `null` but `status: "unreviewed"` before the first review.

#### PUT /admin/property-owners/:userId/identity-review
Record a verdict, replacing any earlier one.

**Body:** `{ "status": "verified" | "rejected", "rejection_reason": "string" }` — `rejection_reason` is required (trimmed, at most 500 characters) for `rejected`, and ignored for `verified`.

**Response:** `{ status: "AK", data: review, message: "Owner verified" | "Owner rejected" }`, `review` as in the GET above.

**Fails with:** `404` "Property Owner not found"; `400` `PROFILE_INCOMPLETE` when verifying an owner with no profile (rejecting one is allowed); `400` `{ errors: [...] }` for a bad `status` or a missing reason.

#### POST /admin/property-owners/:userId/confirm-email
Not part of the review: the admin vouches for the owner's email, setting `is_verified = true` as the emailed verification link would, so an owner whose email never arrived can log in (no more `403` `NOT_VERIFIED`). Leaves the Identity Review as it is. An already confirmed email is left alone, still `200`.

**Body:** none. **Response:** `{ status: "AK", message: "Email confirmed" }`. **Fails with:** `404` "Property Owner not found".

#### GET /admin/property-owners/:userId/file/:fileId/view-url
A [Signed View URL](#get-filesviewtoken-public) (5 minutes) for one of the owner's personal Documents: `{ status: "AK", data: { url } }`. `404` if the Document isn't that owner's.

---

## Admin — Properties (`/admin/properties`)

**Auth:** `admin` only

All endpoints in this section return `404` (not an empty array) when there's nothing to return.

### GET /admin/properties
List all properties across all users. Each row includes the optional details (`land_area_sqft`, `land_area_unit`, `number_of_units`, `year_built_bs`, `latitude`, `longitude`), formatted as in [GET /user/properties](#get-userproperties). Supports `?mobile_number=`, `?property_type_id=`, `?district_id=`, `?is_vacant=`, and `?property_owner_id=` query filters (all optional, combinable).

### GET /admin/properties/documents
List all property documents.

---

## Admin — Admins (`/admin/admins`)

**Auth:** `admin` only

Admins can't self-register (`POST /auth/register` takes Property Owners only). The first admin is created on the server with `npm run create-admin` (see the README); every later one is invited by an existing admin here.

An **Admin Invite** works like a Tenant [Invite](#post-property-ownertenant): the invitee is created with an unusable password, `is_verified = true` and `invite_pending = true`, and is emailed a link to set their own, `${ADMIN_BASE_URL}/set-password?token=<inviteToken>` (the admin console, not the Property Owner app). The token is valid for **7 days** and is used with [`POST /auth/reset-password`](#post-authreset-password). Until then, logging in is `403` `INVITE_PENDING`, with "ask another admin to resend it" in the message.

Unlike a Tenant Invite, the response always carries the link as `invite_link`: only an admin sees it, and it lets them pass it on another way if the email doesn't arrive. The email is sent in the background; a failed send doesn't fail the request.

The server needs `ADMIN_BASE_URL` set (the admin console's origin, no trailing slash); without it, inviting and resending are `500` "ADMIN_BASE_URL is not set".

### GET /admin/admins
Every admin, oldest first. Returns `200` with `data: []` when empty (never in practice: the caller is an admin).

**Response:**
```json
{
  "status": "AK",
  "data": [
    {
      "user_id": "uuid",
      "email": "string",
      "invite_pending": false,
      "is_active": true,
      "created_at": "2026-10-17T09:12:44.120Z"
    }
  ]
}
```

### POST /admin/admins
Invite an admin.

**Body:** `{ "email": "string" }` — trimmed, as for `/auth/register`.

**Response:** `{ status: "AK", data: { admin, invite_link }, message: "Admin invited" }` — `admin` has the fields listed under `GET /admin/admins`, with `invite_pending: true`.

**Fails with:** `400` "An account with this email already exists" (any user type); a malformed email is `400` `{ errors: [...] }`.

### POST /admin/admins/:userId/invite
Resend an Admin Invite: a new 7-day token and a new email. Earlier links keep working until they expire or one of them is used.

**Body:** none.

**Response:** `{ status: "AK", data: { invite_link }, message: "Invite sent" }`

**Fails with:** `404` "Admin not found" (no admin with this ID); `400` "This admin has already set a password" (not invite pending).

---

## Lookup Tables

The small reference tables other records point at by id. All 16 behave the same way ([ADR-0011](docs/adr/0011-lookup-rows-in-use-cannot-be-deleted.md)); the table below lists what differs.

**Auth:** GET is open to `admin`, `property_owner` and `tenant`. POST, PUT and DELETE are `admin` only (`403` otherwise).

| Method | Path | Notes |
|---|---|---|
| GET | `/<path>` | Every row, ordered by `id`. |
| GET | `/<path>/:id` | `404` if there's no such row (or the id isn't a positive integer). |
| GET | `/<path>/by-<parent>?<parent>_id=` | Geography only (see below): one parent's rows. `400` if the id isn't a positive integer. |
| POST | `/<path>` | Create. Body: the table's fields, plus `id` where noted. |
| PUT | `/<path>/:id` | Update — a full replace of the fields. `PUT /<path>?id=` is accepted too, for older clients; prefer the path form. |
| DELETE | `/<path>/:id` | Delete — refused with `409` if anything uses the row (see below). |

**Responses:** `{ status: "AK", data }` for reads; writes add `message` (e.g. `"Payment method created successfully"`). Text values are stored capitalised (`INITCAP`: `"bank transfer"` → `"Bank Transfer"`); country `iso`/`iso3`/`name` are stored upper-case. `NUMERIC` values come back as strings (see [Conventions](#conventions)).

**Errors:**
- `400` validation envelope `{ errors: [{ field, message }] }` — a missing or malformed field, a missing `id` where one is required, a parent that doesn't exist (`field` is the parent column).
- `400 { status: "NAK", message: "<Label> already exists" }` — a duplicate value (case-insensitive for text; geography names only need to be unique within their parent), or an `id` that's taken.
- `404` — no such row.
- `409 { status: "NAK", message }` — the row is in use (`"Country is in use by 7 provinces and 3 user profiles, so it cannot be deleted"`), the app depends on it (`"Payment purpose 1 is required by the system and cannot be deleted: id 1 is rent (RENT_PURPOSE_ID)"`), or the table is fixed.
- `500 { status: "NAK", message: "Something went wrong" }` — an unexpected error. (Earlier builds returned these as HTTP `200` with `status: "NAK"`.)

| Path | Fields (POST/PUT body) | `id` on create | Notes |
|---|---|---|---|
| `/user-type` | `name` (≤ 20, letters/spaces/hyphens) | — | **Read-only.** Seeded `1 = admin`, `2 = property_owner`, `3 = tenant`; authorization matches users by these names, so create, update and delete all return `409`. `POST /auth/register` accepts only `2`. |
| `/gender` | `name` (≤ 20, letters/spaces/hyphens) | required | |
| `/country` | `iso` (2 letters), `name` (≤ 80), `nicename` (≤ 80), `iso3` (3 letters, optional), `numcode` (whole number 0–999, optional), `phonecode` (whole number 0–99999) | optional | Each of `iso`, `name`, `nicename`, `iso3`, `numcode`, `phonecode` must be unique. |
| `/province` | `name` (≤ 80, letters/digits/spaces/hyphens/brackets), `country_id` | optional | Parent: country — `GET /province/by-country?country_id=`. |
| `/district` | `name` (≤ 80, letters/spaces/hyphens), `province_id` | optional | Parent: province — `GET /district/by-province?province_id=`. |
| `/municipality` | `name` (≤ 80, letters/spaces/hyphens), `district_id` | optional | Parent: district — `GET /municipality/by-district?district_id=`. |
| `/file-category` | `name` (≤ 50), `code` | required | Identity documents. See [Category codes](#category-codes). |
| `/property-file-category` | `name` (≤ 50), `code` | required | Property documents. See [Category codes](#category-codes). |
| `/agreement-file-category` | `name` (≤ 50), `code` | required | [Agreement documents](#agreement-documents). See [Category codes](#category-codes). |
| `/property-type` | `name` (≤ 50, letters/spaces/hyphens) | required | |
| `/agreement-duration` | `duration_in_years` (whole number 1–999) | optional | Seeded `1, 2, 3, 5`. |
| `/increment-duration` | `increment_duration_in_years` (whole number 1–999) | optional | Seeded `1, 2, 3`. |
| `/increment-percentage` | `increment_percentage` (0.01–100) | optional | Seeded `5, 10, 15, 20`. |
| `/payment-period` | `payment_period` (≤ 20, letters/spaces/hyphens) | — | **Fixed set:** `Monthly, Quarterly, Half-yearly, Yearly` (ids 1–4). Rent is priced by these ids, so they can't be deleted and no new period can be added (`409`); renaming is allowed. |
| `/payment-purpose` | `payment_purpose` (≤ 30, letters/spaces/hyphens) | required | Seeded `Rent, Advance, Security Deposit, Utilities, Maintenance, Other`. **Id 1 (Rent) can't be deleted** — it's what makes a Payment rent. |
| `/payment-method` | `payment_method` (≤ 30, letters/spaces/hyphens) | required | Seeded `Cash, Bank Transfer, eSewa, Khalti, Cheque, Other`. |

**`id` on create:** "required" tables have no id sequence, so send the `id`; "optional" ones assign the next id if you leave it out.

#### Deleting

A row anything else references can't be deleted (`409`, naming what uses it), whatever the database would otherwise do — deleting a file category would hide every document in it, deleting a country would take its provinces, districts and municipalities with it. Rows the app depends on are locked the same way: user types, payment periods 1–4, payment purpose 1, and the reserved category codes below. An unused, unlocked row deletes normally.

#### Category codes

All three category tables carry a stable `code` alongside `name`, e.g. `{ "id": 2, "name": "Citizenship (Front)", "code": "citizenship_front" }`. **Match categories by `code`, never by `name` or `id`.** `name` is an admin-editable label, and ids can differ between environments.

- **Format:** `^[a-z][a-z0-9_]{1,39}$`, unique within its table.
- **Create:** `code` is required.
- **Update:** `code` can't change. Sending back the stored value is ignored, so a client can send the whole row. A different value returns `400 code cannot be changed`.
- **Delete:** reserved codes are what the app uploads into without asking the user. Deleting one returns `409 <code> is used by the app and cannot be deleted`. Their names can still be edited.

Errors (`400` validation envelope, `field: "code"`): `code is required`, `code must be lowercase letters, digits or underscores, starting with a letter (2–40 chars)`, `code already exists`, `code cannot be changed`.

| Table | id | name | code | |
|---|---|---|---|---|
| file | 1 | Photo | `photo` | |
| file | 2 | Citizenship (Front) | `citizenship_front` | reserved |
| file | 3 | Citizenship (Back) | `citizenship_back` | reserved |
| file | 4 | Driving License | `driving_license` | |
| file | 5 | Passport | `passport` | |
| property file | 1 | Lalpurja | `lalpurja` | reserved |
| property file | 3 | Picture Of Property | `property_photo` | reserved |
| property file | 4 | Any Other Relevant Document | `other` | |
| property file | 5 | Map/Naxa Of Property | `naxa` | |
| agreement file | 1 | Signed Contract | `signed_contract` | reserved |
| agreement file | 2 | Any Other Relevant Document | `other` | |

---

## Common Error Responses

| Status | Meaning |
|--------|---------|
| 400 | Validation error or duplicate data |
| 401 | Missing or invalid JWT |
| 403 | User not verified / inactive / wrong user type — never "not your record" |
| 404 | Resource not found, or not yours (indistinguishable on purpose) |
| 500 | Server error |

Validation errors return:
```json
{
  "errors": [{ "field": "fieldName", "message": "error message" }]
}
```
