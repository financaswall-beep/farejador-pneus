// Obra 300 (2026-07-05): mezanino da portaria da matriz — operatorLabel/sendStatic/mapWriteError/dashboardPayload.
// VERBATIM das linhas 326-375 do route.ts pré-obra + prefixo 'export ' nas declarações
// de topo (transformação mecânica; o gerador prova a reversa). Porta: ./route.js.
import { readFile } from 'node:fs/promises';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { publicDir } from './route-schemas.js';
import { env } from '../../shared/config/env.js';
import path from 'node:path';
import { getAdminContext } from '../auth.js';

export function operatorLabel(request: FastifyRequest): string {
  const context = getAdminContext(request);
  if (context.authType === 'session') {
    return `${context.displayName} (${context.username ?? context.collaboratorId})`.slice(0, 120);
  }
  const raw = request.headers['x-operator-label'];
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim().slice(0, 120);
  }
  return 'admin';
}

export async function sendStatic(reply: FastifyReply, file: string, type: string) {
  const content = await readFile(path.join(publicDir, file));
  return reply.header('Content-Type', type).send(content);
}

export function mapWriteError(err: unknown): { status: number; error: string } {
  if (err instanceof Error && ['purchase_credit_unavailable','purchase_credit_disabled'].includes(err.message))
    return {status:409,error:err.message};
  if (err instanceof Error && ['purchase_credit_invalid','purchase_installment_required','payment_details_required','settlement_target_invalid'].includes(err.message))
    return {status:400,error:err.message};
  if (err instanceof Error && err.message==='Compra a prazo indisponível para este fornecedor ou data.')
    return {status:409,error:'purchase_credit_target_unavailable'};
  if (!(err instanceof Error)) {
    return { status: 500, error: 'internal_server_error' };
  }

  if (err.message === 'branch_approval_required') return { status: 409, error: err.message };
  if (['sale_plan_invalid','sale_plan_dates_invalid','sale_plan_total_mismatch'].includes(err.message))
    return { status: 400, error: err.message };
  if (['sale_plan_finance_required','sale_plan_in_transit','sale_installment_changed'].includes(err.message))
    return { status: 409, error: err.message };
  const dbError = err as Error & { code?: string; constraint?: string };
  if (['purchase_group_closed','purchase_group_not_empty','purchase_already_grouped',
    'expense_already_grouped','purchase_order_split_across_groups','expense_owned_by_other_module',
    'purchase_cancelled'].includes(err.message)) return { status: 409, error: err.message };
  if (['purchase_group_not_found','purchase_group_link_not_found'].includes(err.message)) return { status: 404, error: err.message };
  if (dbError.code === '23505' && dbError.constraint?.startsWith('wholesale_purchase_group_')) {
    return { status: 409, error: dbError.constraint.includes('expenses') ? 'expense_already_grouped' : 'purchase_already_grouped' };
  }
  if (err.message === 'expense_receipt_not_found') return { status: 404, error: err.message };
  if (err.message === 'expense_receipt_confirmation_required') return { status: 400, error: err.message };
  if (['expense_receipt_already_linked', 'expense_receipt_processing', 'receipt_belongs_to_trip', 'receipt_belongs_to_expense'].includes(err.message)) {
    return { status: 409, error: err.message };
  }
  if (dbError.code === '23505' && dbError.constraint?.startsWith('wholesale_suppliers_normalized_')) {
    return { status: 409, error: 'supplier_duplicate' };
  }
  if (['idempotency_conflict', 'idempotency_incomplete'].includes(err.message)) {
    return { status: 409, error: err.message };
  }
  if (['operation_vehicle_type_conflict','stock_vehicle_type_conflict',
    'catalog_stock_vehicle_type_conflict','purchase_vehicle_type_conflict'].includes(err.message)) {
    return { status: 409, error: 'vehicle_type_conflict' };
  }
  if (err.message === 'idempotency_key_required') {
    return { status: 400, error: err.message };
  }
  if (['invalid_percent','invalid_fee','commission_percent_required',
       'commission_percent_not_applicable','monthly_fee_required',
       'monthly_fee_not_applicable'].includes(err.message)) {
    return { status: 400, error: err.message };
  }
  if (err.message === 'slug_already_exists') {
    return { status: 409, error: err.message };
  }
  if (['receipt_not_reviewable', 'receipt_processing', 'receipt_suggestion_stale',
       'receipt_possible_duplicate_confirmation_required',
       'receipt_legacy_expense_confirmation_required',
       'receipt_legacy_expense_conflict'].includes(err.message)) {
    return { status: 409, error: err.message };
  }
  if (['receipt_amount_invalid', 'receipt_amount_above_limit',
       'receipt_document_date_future', 'receipt_competence_confirmation_required',
       'receipt_retroactive_confirmation_required', 'receipt_payment_date_required',
       'receipt_payment_date_future', 'receipt_competence_future',
       'receipt_due_date_required', 'receipt_actor_required', 'category_invalid',
       'reason_required'].includes(err.message)) {
    return { status: 400, error: err.message };
  }
  if (['lot_description_required', 'lot_total_cost_invalid', 'lot_receipt_quantity_mismatch',
       'wholesale_finance_disabled', 'received_at_required', 'received_before_purchase',
       'payment_details_required', 'purchase_kind_items_mismatch',
       'purchase_quantity_invalid', 'purchase_unit_cost_invalid',
       'unit_cost_cent_precision', 'purchase_line_total_too_large',
       'purchase_total_too_large', 'purchased_at_future', 'paid_at_future',
       'freight_amount_invalid', 'discount_amount_invalid',
       'discount_exceeds_purchase', 'due_date_required', 'installments_total_mismatch',
       'installment_amount_invalid', 'purchase_allocation_failed',
       'purchase_received_quantity_invalid', 'purchase_receipt_items_incomplete',
       'purchase_receipt_empty', 'purchase_receipt_exceeds_order',
       'occurred_at_future', 'document_date_future', 'competence_month_future',
       'received_at_future', 'settled_at_future', 'refunded_at_future',
       'business_date_future', 'due_date_before_purchase'].includes(err.message)) {
    return { status: 400, error: err.message };
  }
  if (['sale_items_required', 'sale_items_limit', 'sale_quantity_invalid', 'sale_unit_price_invalid',
       'sale_discount_invalid', 'unit_price_cent_precision', 'discount_cent_precision',
       'discount_exceeds_line_total', 'sale_line_total_too_large',
       'sale_total_too_large'].includes(err.message)) {
    return { status: 400, error: err.message };
  }
  if (['receipt_not_found', 'receipt_blob_not_found', 'receipt_attempt_not_found']
    .includes(err.message)) {
    return { status: 404, error: 'receipt_not_found' };
  }
  if (err.message.startsWith('purchase_stock_consumed')
      || err.message.startsWith('purchase_stock_changed')
      || err.message.startsWith('stock_measure_missing')
      || err.message === 'stock_measure_brand_conflict'
      || err.message === 'stock_has_reservations'
      || err.message === 'stock_has_transfer_history'
      || err.message === 'catalog_product_not_found'
      || err.message === 'purchase_order_not_open'
      || err.message === 'purchase_already_linked'
      || err.message === 'payroll_payment_conflict') {
    return { status: 409, error: err.message };
  }

  if (err.message.includes('conversation_contact_not_found')) {
    return { status: 400, error: 'conversation_contact_not_found' };
  }

  if (
    err.message.includes('Pedido ja registrado') ||
    err.message.includes('duplicate key') ||
    err.message.includes('unique')
  ) {
    return { status: 409, error: 'already_registered' };
  }

  // Validações de escrita do galpão (atacado) — erro do usuário, não 500.
  if (['measure_not_in_catalog', 'measure_required', 'quantity_invalid', 'cost_invalid',
       'name_required', 'supplier_required', 'supplier_not_found', 'items_required',
       'measure_not_found', 'reason_required', 'min_invalid',
       'seller_collaborator_not_found', 'price_invalid'].includes(err.message)) {
    return { status: 400, error: err.message };
  }

  // Baixa manual (0128): 'baixa_maior_que_estoque:<qtd>' carrega o saldo real no código.
  if (err.message.startsWith('baixa_maior_que_estoque')) {
    return { status: 409, error: err.message };
  }

  // Venda walk-in atomica: conflitos de saldo/custo/idempotencia sao estados
  // comerciais corrigiveis, nao falhas internas do servidor.
  if ([
    'walkin_measure_not_found',
    'walkin_cost_missing',
    'walkin_stock_insufficient',
    'walkin_stock_ambiguous',
    'walkin_idempotency_conflict',
    'walkin_product_not_sellable',
    'catalog_price_missing',
    'catalog_price_changed',
    'pickup_not_found',
    'stock_reservation_already_released',
    'stock_group_protected',
    'stock_group_not_editable',
  ].includes(err.message)) {
    return { status: 409, error: err.message };
  }

  if ([
    'sale_customer_not_found', 'sale_customer_required', 'sale_customer_phone_invalid',
    'sale_customer_name_required', 'sale_customer_mode_invalid', 'sale_customer_phone_exists',
    'walkin_items_required',
    'walkin_idempotency_required',
    'walkin_item_invalid',
    'walkin_total_invalid',
    'walkin_unit_not_found',
  ].includes(err.message)) {
    return { status: 400, error: err.message };
  }

  if (err.message.includes('payroll_expense_locked')) {
    return { status: 409, error: 'payroll_expense_locked' };
  }
  if (err.message.includes('receipt_expense_locked')) {
    return { status: 409, error: 'receipt_expense_locked' };
  }
  if (['receipt_expense_not_repairable', 'receipt_expense_repair_failed']
    .includes(err.message)) {
    return { status: 409, error: err.message };
  }
  if (err.message === 'receipt_expense_not_found') {
    return { status: 404, error: err.message };
  }

  return { status: 500, error: 'internal_server_error' };
}

export function dashboardPayload(rows: unknown[]) {
  const chatwootBaseUrl = env.CHATWOOT_API_BASE_URL?.replace(/\/api\/v1\/?$/, '').replace(/\/$/, '') ?? null;
  return {
    environment: env.FAREJADOR_ENV,
    chatwoot_account_id: env.CHATWOOT_ACCOUNT_ID ?? null,
    chatwoot_base_url: chatwootBaseUrl,
    agent_v2_worker_enabled: env.AGENT_V2_WORKER_ENABLED,
    rows,
  };
}
