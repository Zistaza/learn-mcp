-- Migration 001: Messy flat sales export (unnormalized staging table).
-- Loaded intentionally with 1NF, 2NF, 3NF violations and update/insertion/deletion anomalies
-- so learners and tools can compare the flat table against the 3NF schema.

CREATE SCHEMA IF NOT EXISTS staging;

CREATE TABLE IF NOT EXISTS staging.flat_sales (
  row_id SERIAL PRIMARY KEY,
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_phones TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  customer_address TEXT NOT NULL,
  category_id TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_description TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  list_price_pkr NUMERIC(12, 2) NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price_pkr NUMERIC(12, 2) NOT NULL,
  line_tags TEXT NOT NULL
);

INSERT INTO staging.flat_sales (
  org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_phones, customer_city, customer_address,
  category_id, category_name, category_description,
  product_id, product_name, list_price_pkr, quantity, unit_price_pkr, line_tags
) VALUES
  -- Q1 2026: Al-Noor Grocers at old Clifton address; Canola Oil list price at 2750.00
  (
    'org_demo_karachi', 'ORD-2026-001', '2026-01-12', 'delivered',
    'CUST-101', 'Al-Noor Grocers', 'orders@alnoorgrocers.pk', '+92-300-1112233, +92-21-35830011', 'Karachi', '14 Clifton Block 5, Karachi',
    'CAT-GRAINS', 'Grains & Staples', 'Rice, flour, pulses, and dry staples',
    'SKU-RICE-25KG', 'Super Basmati Rice 25kg', 6500.00, 12, 6500.00, 'staple,bulk'
  ),
  (
    'org_demo_karachi', 'ORD-2026-001', '2026-01-12', 'delivered',
    'CUST-101', 'Al-Noor Grocers', 'orders@alnoorgrocers.pk', '+92-300-1112233, +92-21-35830011', 'Karachi', '14 Clifton Block 5, Karachi',
    'CAT-OILS', 'Cooking Oils', 'Edible oils and ghee packs',
    'SKU-OIL-5L', 'Canola Cooking Oil 5L', 2750.00, 20, 2750.00, 'fast-moving,kitchen'
  ),
  (
    'org_demo_karachi', 'ORD-2026-002', '2026-02-05', 'delivered',
    'CUST-102', 'Sindh Supermart', 'purchasing@sindhsupermart.pk', '+92-321-4445566', 'Hyderabad', 'Plot 9 Auto Bhan Road, Hyderabad',
    'CAT-OILS', 'Cooking Oils', 'Edible oils and ghee packs',
    'SKU-OIL-5L', 'Canola Cooking Oil 5L', 2750.00, 30, 2750.00, 'fast-moving,bulk'
  ),
  (
    'org_demo_karachi', 'ORD-2026-002', '2026-02-05', 'delivered',
    'CUST-102', 'Sindh Supermart', 'purchasing@sindhsupermart.pk', '+92-321-4445566', 'Hyderabad', 'Plot 9 Auto Bhan Road, Hyderabad',
    'CAT-BEV', 'Beverages', 'Tea, coffee, and powdered drinks',
    'SKU-TEA-900G', 'Tapal Danedar Tea 900g', 1650.00, 24, 1650.00, 'beverage,retail'
  ),
  (
    'org_demo_karachi', 'ORD-2026-003', '2026-03-19', 'delivered',
    'CUST-103', 'Meezan Cash & Carry', 'buyer@meezancash.pk', '+92-333-7778899, +92-21-34981122', 'Karachi', 'Shop 4 Gulshan-e-Iqbal Block 13, Karachi',
    'CAT-DAIRY', 'Dairy & Chilled', 'UHT milk, butter, and ghee',
    'SKU-MILK-12L', 'Olpers Full Cream Milk 12x1L', 3840.00, 15, 3840.00, 'dairy,cold-chain'
  ),
  (
    'org_demo_karachi', 'ORD-2026-004', '2026-04-08', 'delivered',
    'CUST-101', 'Al-Noor Grocers', 'orders@alnoorgrocers.pk', '+92-300-1112233, +92-21-35830011', 'Karachi', '14 Clifton Block 5, Karachi',
    'CAT-GRAINS', 'Grains & Staples', 'Rice, flour, pulses, and dry staples',
    'SKU-FLOUR-20KG', 'Chakki Whole Wheat Flour 20kg', 2900.00, 25, 2900.00, 'staple'
  ),
  -- Q2/Q3 2026: Al-Noor Grocers moves to DHA Phase 6; Canola Oil list price increases to 2950.00
  (
    'org_demo_karachi', 'ORD-2026-005', '2026-05-22', 'delivered',
    'CUST-104', 'Makran Provision Store', 'supply@makranprovision.pk', '+92-345-2223344', 'Gwadar', 'Marine Drive Commercial Lot 3, Gwadar',
    'CAT-GRAINS', 'Grains & Staples', 'Rice, flour, pulses, and dry staples',
    'SKU-RICE-25KG', 'Super Basmati Rice 25kg', 6500.00, 18, 6400.00, 'staple,bulk'
  ),
  (
    'org_demo_karachi', 'ORD-2026-006', '2026-07-14', 'delivered',
    'CUST-101', 'Al-Noor Grocers', 'orders@alnoorgrocers.pk', '+92-300-1112233, +92-21-35830011', 'Karachi', '88 DHA Phase 6 Bukhari Commercial, Karachi',
    'CAT-OILS', 'Cooking Oils', 'Edible oils and ghee packs',
    'SKU-OIL-5L', 'Canola Cooking Oil 5L', 2950.00, 25, 2950.00, 'fast-moving,kitchen'
  ),
  (
    'org_demo_karachi', 'ORD-2026-006', '2026-07-14', 'delivered',
    'CUST-101', 'Al-Noor Grocers', 'orders@alnoorgrocers.pk', '+92-300-1112233, +92-21-35830011', 'Karachi', '88 DHA Phase 6 Bukhari Commercial, Karachi',
    'CAT-BEV', 'Beverages', 'Tea, coffee, and powdered drinks',
    'SKU-TEA-900G', 'Tapal Danedar Tea 900g', 1650.00, 16, 1650.00, 'beverage'
  ),
  (
    'org_demo_karachi', 'ORD-2026-007', '2026-08-29', 'shipped',
    'CUST-105', 'Sukkur Trade Hub', 'accounts@sukkurhub.pk', '+92-301-8889900', 'Sukkur', 'Station Road Warehouse 7, Sukkur',
    'CAT-DAIRY', 'Dairy & Chilled', 'UHT milk, butter, and ghee',
    'SKU-MILK-12L', 'Olpers Full Cream Milk 12x1L', 3840.00, 20, 3840.00, 'dairy'
  ),
  (
    'org_demo_karachi', 'ORD-2026-007', '2026-08-29', 'shipped',
    'CUST-105', 'Sukkur Trade Hub', 'accounts@sukkurhub.pk', '+92-301-8889900', 'Sukkur', 'Station Road Warehouse 7, Sukkur',
    'CAT-GRAINS', 'Grains & Staples', 'Rice, flour, pulses, and dry staples',
    'SKU-FLOUR-20KG', 'Chakki Whole Wheat Flour 20kg', 2900.00, 30, 2850.00, 'staple,bulk'
  ),
  -- Only order carrying Spices & Herbs / Saffron (demonstrates deletion anomaly if deleted)
  (
    'org_demo_karachi', 'ORD-2026-008', '2026-10-03', 'cancelled',
    'CUST-102', 'Sindh Supermart', 'purchasing@sindhsupermart.pk', '+92-321-4445566', 'Hyderabad', 'Plot 9 Auto Bhan Road, Hyderabad',
    'CAT-SPICES', 'Spices & Herbs', 'Packaged whole spices and seasoning',
    'SKU-SAFFRON-100G', 'Iranian Saffron Tin 100g', 14500.00, 2, 14500.00, 'premium,spice'
  ),
  (
    'org_demo_karachi', 'ORD-2026-009', '2026-11-18', 'confirmed',
    'CUST-101', 'Al-Noor Grocers', 'orders@alnoorgrocers.pk', '+92-300-1112233, +92-21-35830011', 'Karachi', '88 DHA Phase 6 Bukhari Commercial, Karachi',
    'CAT-GRAINS', 'Grains & Staples', 'Rice, flour, pulses, and dry staples',
    'SKU-RICE-25KG', 'Super Basmati Rice 25kg', 6500.00, 10, 6500.00, 'staple'
  ),
  (
    'org_demo_karachi', 'ORD-2026-009', '2026-11-18', 'confirmed',
    'CUST-101', 'Al-Noor Grocers', 'orders@alnoorgrocers.pk', '+92-300-1112233, +92-21-35830011', 'Karachi', '88 DHA Phase 6 Bukhari Commercial, Karachi',
    'CAT-OILS', 'Cooking Oils', 'Edible oils and ghee packs',
    'SKU-OIL-5L', 'Canola Cooking Oil 5L', 2950.00, 12, 2950.00, 'fast-moving'
  ),
  -- Second isolated demo tenant for cross-company verification
  (
    'org_demo_lahore', 'ORD-LHR-001', '2026-09-10', 'delivered',
    'CUST-201', 'Ravi Bazaar Co', 'orders@ravibazaar.pk', '+92-300-5556677', 'Lahore', '19 Mall Road, Lahore',
    'CAT-GRAINS', 'Grains & Staples', 'Lahore warehouse staples',
    'SKU-LHR-RICE', 'Kainat Sella Rice 25kg', 5900.00, 40, 5900.00, 'staple'
  );
