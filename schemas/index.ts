import { currentBsYear } from '../utils/nepaliCalendar';

// Keyed by DB column, like every other schema here. The request field is
// `birth_country_id`; the { birth_country_id: 'country_id' } alias that every
// caller passes maps it onto this `country_id` column. Naming the key
// `birth_country_id` made that alias a silent no-op — pickFields matches
// aliases against schema keys — so birth country was written as NULL on every
// insert and update.
export const UserDetailsSchema: Record<string, object> = {
  country_id: { type: 'int', optional: true },
  birth_province_id: { type: 'int', optional: true },
  birth_district_id: { type: 'int', optional: true },
  gender_id: { type: 'int', optional: true },
  citizenship_issue_district_id: { type: 'int', optional: true },
  first_name: { type: 'string', maxLen: 50, regex: /^[A-Za-z\s\-]+$/ },
  middle_name: { type: 'string', maxLen: 50, regex: /^[A-Za-z\s\-]+$/, optional: true },
  last_name: { type: 'string', maxLen: 50 },
  dob: { type: 'date', before: 'today' },
  father_full_name: { type: 'string', maxLen: 100, regex: /^[A-Za-z\s\-]+$/ },
  nin_number: { type: 'string', maxLen: 10, regex: /^[0-9A-Za-z]+$/ },
  mobile_number: { type: 'digits', min: 10, max: 15 },
  citizenship_number: { type: 'string', maxLen: 20, regex: /^[a-zA-Z0-9\s\-\/]+$/ },
  citizenship_issue_date: { type: 'date', before: 'today' },
  bank_account_number: { type: 'string', maxLen: 20, regex: /^[a-zA-Z0-9\s\-\/]+$/ },
  bank_name: { type: 'string', maxLen: 100, regex: /^[A-Za-z\s\-]+$/ },
};

export const AddressSchema: Record<string, object> = {
  country_id: { type: 'int', optional: true },
  province_id: { type: 'int', optional: true },
  district_id: { type: 'int', optional: true },
  municipality_id: { type: 'int', optional: true },
  ward_number: { type: 'int' },
  street_name: { type: 'string', minLen: 3, maxLen: 100 },
  house_number: { type: 'string', maxLen: 10, regex: /^[A-Za-z0-9\s\-]+$/, optional: true },
  contact_number_1: { type: 'digits', min: 5, max: 15 },
  contact_number_2: { type: 'digits', min: 5, max: 15, optional: true },
  contact_address: { type: 'string', minLen: 5, maxLen: 200 },
};

export const PropertySchema: Record<string, object> = {
  country_id: { type: 'int', optional: true },
  province_id: { type: 'int', optional: true },
  district_id: { type: 'int', optional: true },
  municipality_id: { type: 'int', optional: true },
  property_type_id: { type: 'int', optional: true },
  ward_number: { type: 'int' },
  street_name: { type: 'string', minLen: 3, maxLen: 100 },
  house_number: { type: 'string', maxLen: 10, regex: /^[A-Za-z0-9\s\-]+$/, optional: true },
  property_name: { type: 'string', minLen: 3, maxLen: 100 },
  property_description: { type: 'string', maxLen: 500, optional: true },
  property_value: { type: 'decimal', maxLen: 15, optional: true },
  // Optional descriptive fields. On update, a field left out keeps its stored
  // value (pickFields skips undefined); null clears it. The pairings
  // (area + unit, latitude + longitude) are enforced in
  // middleware/validations.js, since a schema entry only sees its own field.
  land_area_sqft: { type: 'float', gt: 0, max: 999999999, optional: true },
  land_area_unit: { type: 'enum', values: ['ropani', 'bigha'], optional: true },
  number_of_units: { type: 'int', min: 1, max: 999, optional: true },
  year_built_bs: { type: 'int', min: 1900, max: currentBsYear, optional: true },
  latitude: { type: 'float', min: -90, max: 90, optional: true },
  longitude: { type: 'float', min: -180, max: 180, optional: true },
};

// is_vacant is intentionally excluded — it's derived from Agreement state
// (ADR-0004) and must not be directly settable via the property update endpoint.
export const AgreementSchema: Record<string, object> = {
  property_id: {
    type: 'string',
    regex: /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
  },
  start_date: { type: 'date' },
  end_date: { type: 'date', optional: true },
  rent_amount: { type: 'decimal', maxLen: 15 },
  security_deposit: { type: 'decimal', maxLen: 15, optional: true },
  advance_amount: { type: 'decimal', maxLen: 15, optional: true },
  agreement_duration_id: { type: 'int' },
  payment_period_id: { type: 'int' },
  // Must be provided together or not at all — enforced in agreementService, not here.
  increment_duration_id: { type: 'int', optional: true },
  increment_percentage_id: { type: 'int', optional: true },
};

// agreement_id is intentionally excluded — it comes from the route
// (:agreementId), never the body, same posture PropertySchema takes with
// is_vacant. covers_period_start is required only when payment_purpose_id is
// rent — that pairing is enforced in paymentService, not here (ADR-0007).
export const PaymentSchema: Record<string, object> = {
  payment_purpose_id: { type: 'int' },
  payment_method_id: { type: 'int' },
  amount: { type: 'decimal', maxLen: 15 },
  paid_on: { type: 'date', before: 'today' },
  covers_period_start: { type: 'date', optional: true },
  remarks: { type: 'string', maxLen: 255, optional: true },
};

// A lump sum covering several rent periods. Always rent, so there is no
// payment_purpose_id; covers_period_start is the first period it covers.
export const BulkPaymentSchema: Record<string, object> = {
  payment_method_id: PaymentSchema.payment_method_id,
  amount: { ...PaymentSchema.amount, gt: 0, maxDecimals: 2 },
  paid_on: PaymentSchema.paid_on,
  covers_period_start: { type: 'date', isoOnly: true },
  remarks: PaymentSchema.remarks,
};

export function pickFields(
  body: Record<string, any>,
  schema: Record<string, object>,
  aliases: Record<string, string> = {}
): Record<string, any> {
  const reverseAliases = Object.fromEntries(
    Object.entries(aliases).map(([reqField, dbCol]) => [dbCol, reqField])
  );
  const result: Record<string, any> = {};
  for (const [dbCol, def] of Object.entries(schema)) {
    const reqField = reverseAliases[dbCol] ?? dbCol;
    const value = body[reqField];
    if (value === undefined) continue;
    // An optional field left blank arrives as "" and must be stored as NULL:
    // "" is not a valid INTEGER/DATE literal, and an empty VARCHAR is not the
    // same thing as "not provided". Required fields never reach here empty —
    // buildValidation rejects them with notEmpty() first.
    const blank = value === null || (typeof value === 'string' && value.trim() === '');
    result[dbCol] = blank && (def as { optional?: boolean }).optional ? null : value;
  }
  return result;
}
