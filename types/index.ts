import { Pool, PoolClient } from 'pg';

export type DbClient = Pool | PoolClient;

export interface User {
  user_id: string;
  email: string;
  password: string;
  user_type_id: number;
  is_verified: boolean;
  is_active: boolean;
  invite_pending: boolean;
  password_last_changed: Date;
  created_at: Date;
  updated_at: Date;
}

export interface UserDetails {
  user_details_id: string;
  user_id: string;
  first_name: string;
  middle_name?: string;
  last_name: string;
  gender_id?: number;
  dob?: Date;
  country_id?: number;
  birth_province_id?: number;
  birth_district_id?: number;
  father_full_name?: string;
  nin_number?: string;
  mobile_number: string;
  citizenship_number?: string;
  citizenship_issue_district_id?: number;
  citizenship_issue_date?: Date;
  bank_account_number?: string;
  bank_name?: string;
  created_at: Date;
  updated_at: Date;
}

export interface Address {
  address_id: string;
  user_id: string;
  country_id?: number;
  province_id?: number;
  district_id?: number;
  municipality_id?: number;
  ward_number: number;
  street_name: string;
  house_number?: string;
  contact_number_1: string;
  contact_number_2?: string;
  contact_address: string;
  created_at: Date;
  updated_at: Date;
}

export interface FileRecord {
  file_id: string;
  user_id: string;
  property_id?: string;
  file_category_id?: number;
  property_file_category_id?: number;
  agreement_id?: string;
  agreement_file_category_id?: number;
  original_name: string;
  mimetype: string;
  file_size: number;
  file_name: string;
  file_path: string;
  upload_date: Date;
  updated_at: Date;
}

export interface Property {
  property_id: string;
  user_id: string;
  country_id?: number;
  province_id?: number;
  district_id?: number;
  municipality_id?: number;
  ward_number: number;
  street_name: string;
  house_number?: string;
  property_type_id?: number;
  property_name: string;
  property_description?: string;
  property_value?: number;
  land_area_sqft?: string | null;
  land_area_unit?: 'ropani' | 'bigha' | null;
  number_of_units?: number | null;
  year_built_bs?: number | null;
  latitude?: string | null;
  longitude?: string | null;
  is_vacant: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface UserDetailsFields {
  first_name?: string;
  middle_name?: string;
  last_name?: string;
  gender_id?: number;
  dob?: Date;
  country_id?: number;
  birth_province_id?: number;
  birth_district_id?: number;
  father_full_name?: string;
  nin_number?: string;
  mobile_number?: string;
  citizenship_number?: string;
  citizenship_issue_district_id?: number;
  citizenship_issue_date?: Date;
  bank_account_number?: string;
  bank_name?: string;
}

export interface AddressFields {
  country_id?: number;
  province_id?: number;
  district_id?: number;
  municipality_id?: number;
  ward_number?: number;
  street_name?: string;
  house_number?: string;
  contact_number_1?: string;
  contact_number_2?: string;
  contact_address?: string;
}

export interface PropertyFields {
  country_id?: number;
  province_id?: number;
  district_id?: number;
  municipality_id?: number;
  ward_number?: number;
  street_name?: string;
  house_number?: string;
  property_type_id?: number;
  property_name?: string;
  property_description?: string;
  property_value?: number;
  land_area_sqft?: number | string | null;
  land_area_unit?: 'ropani' | 'bigha' | null;
  number_of_units?: number | string | null;
  year_built_bs?: number | string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
}

export interface Agreement {
  agreement_id: string;
  property_id: string;
  tenant_id: string;
  start_date: Date;
  end_date?: Date;
  rent_amount: number;
  security_deposit?: number;
  advance_amount?: number;
  agreement_duration_id: number;
  payment_period_id: number;
  increment_duration_id?: number;
  increment_percentage_id?: number;
  status: 'active' | 'ended';
  agreement_reference: string;
  created_by?: string;
  updated_by?: string;
  ended_at?: Date;
  created_at: Date;
  updated_at: Date;
}

// An Agreement as models/agreement.ts reads it: the agreements row joined to
// its lookups and Property, as pg returns it (Date dates, string numerics).
// Queries add display columns on top, hence the index signature.
export interface AgreementRow {
  agreement_id: string;
  property_id: string;
  property_owner_id: string;
  tenant_id: string;
  start_date: Date | string;
  end_date: Date | string | null;
  rent_amount: string | number;
  payment_period_id: number;
  increment_duration_in_years: string | number | null;
  increment_percentage: string | number | null;
  agreement_duration_in_years: string | number;
  status: string;
  [column: string]: any;
}

export interface AgreementFields {
  property_id?: string;
  tenant_id?: string;
  start_date?: Date;
  end_date?: Date;
  rent_amount?: number;
  security_deposit?: number;
  advance_amount?: number;
  agreement_duration_id?: number;
  payment_period_id?: number;
  increment_duration_id?: number;
  increment_percentage_id?: number;
}

export interface Payment {
  payment_id: string;
  payment_reference: number;
  agreement_id: string;
  payment_purpose_id: number;
  payment_method_id: number;
  amount: number;
  paid_on: Date;
  covers_period_start?: Date;
  remarks?: string;
  created_at: Date;
  updated_at: Date;
}

export interface PaymentFields {
  agreement_id?: string;
  payment_purpose_id?: number;
  payment_method_id?: number;
  amount?: number;
  paid_on?: Date;
  covers_period_start?: Date | string | null;
  remarks?: string;
}

export interface FileFields {
  user_id: string;
  file_category_id?: number;
  property_id?: string;
  property_file_category_id?: number;
  agreement_id?: string;
  agreement_file_category_id?: number;
  payment_id?: string;
  original_name: string;
  mimetype: string;
  file_size: number;
  file_name: string;
  file_path: string;
}

export interface UpdateFileFields {
  original_name: string;
  mimetype: string;
  file_size: number;
  file_name: string;
  file_path: string;
}

export interface UserMobile {
  user_id: string;
  mobile_number: string;
}

export interface SessionData {
  is_verified: boolean;
  is_active: boolean;
  userType: string;
}

export interface MulterFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  destination?: string;
  filename?: string;
  path?: string;
  buffer: Buffer;
}
