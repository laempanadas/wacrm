-- ============================================================
-- Migration 047: Backup de segurança dos custom fields
-- Responsabilidade: Criar cópias isoladas das tabelas antes de qualquer alteração
-- ============================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.backup_custom_fields_20261202 AS 
  SELECT * FROM public.custom_fields;

CREATE TABLE IF NOT EXISTS public.backup_contact_custom_values_20261202 AS 
  SELECT * FROM public.contact_custom_values;

COMMIT;
