-- Migration 051: Higienização idempotente de ultimo_pedido_resumo
BEGIN;

UPDATE public.contact_custom_values ccv
SET value = left(
  trim(both ', ' FROM regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                regexp_replace(
                  regexp_replace(
                    ccv.value,
                    '<br\s*/?>|[\r\n]+', ', ', 'gi'
                  ),
                  '<[^>]*>', ' ', 'g'
                ),
                '(\s*[—–\-]\s*)?R\$\s*\d+([.,]\d{1,2})?', '', 'gi'
              ),
              '[•●▪▸*]+|[—–]', ' ', 'g'
            ),
            '(^|,\s*)1\s*x\s+(\d+\s*x\M)', '\1\2', 'gi'
          ),
          '\memp_(carne|hamburguer)\M', 'Empanada de Carne com Ovos', 'gi'
        ),
        '\memp_?calabresa\M', 'Empanada de Calabresa com Cream Cheese', 'gi'
      ),
      '\s+', ' ', 'g'
    ),
    '(,\s*){2,}', ', ', 'g'
  )),
  200
)
FROM public.custom_fields cf
WHERE cf.id = ccv.custom_field_id
  AND cf.field_name = 'ultimo_pedido_resumo'
  AND ccv.value ~* '(<br|[\r\n]|[•●▪▸]|R\$|(^|,\s*)1\s*x\s+\d+\s*x|\memp_)';

DELETE FROM public.contact_custom_values ccv
USING public.custom_fields cf
WHERE cf.id = ccv.custom_field_id
  AND cf.field_name = 'ultimo_pedido_resumo'
  AND (
    trim(coalesce(ccv.value, '')) = ''
    OR ccv.value ~* '(<br|[•●]|R\$|^1x\s+Pedido\s+La\s+Empanadas$)'
  );

COMMIT;
