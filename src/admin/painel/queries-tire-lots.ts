import type { Pool } from 'pg';
import { pool as defaultPool } from '../../persistence/db.js';
import { env } from '../../shared/config/env.js';

export interface TireLotFilters {
  vehicle_type?: string;
  search?: string; status?: 'all' | 'open' | 'pending' | 'closed' | 'cancelled'; page?: number;
}

// One statement gives rows, counts and inventory value from the same snapshot.
export async function listTireLots(filters: TireLotFilters = {}, db: Pool = defaultPool, canViewTrip = false) {
  const result = await db.query(`WITH base_lots AS (
    SELECT l.*, 'LT-'||lpad(l.lot_number::text,6,'0') lot_code,
      CASE WHEN o.id IS NOT NULL THEN 'OC-'||to_char(o.created_at AT TIME ZONE 'America/Sao_Paulo','YYYY')
        ||'-'||lpad(o.order_number::text,6,'0') ELSE left(p.id::text,8) END purchase_code,
      p.supplier_reference purchase_reference,p.status purchase_status,
      p.payment_status,p.stock_applied_at received_at,s.name supplier_name,
      l.quantity_on_hand-l.quantity_reserved available_quantity,
      COALESCE(l.accepted_quantity,0)-l.quantity_on_hand exited_quantity,
      CASE WHEN l.quantity_on_hand>0 THEN l.remaining_cost/l.quantity_on_hand ELSE l.allocated_cost/l.ordered_quantity END unit_cost,
      CASE WHEN p.status='cancelled' THEN 'cancelled'
        WHEN l.accepted_quantity IS NULL THEN 'pending'
        WHEN l.quantity_on_hand=0 THEN 'closed' ELSE 'open' END status
    FROM commerce.tire_lots l
    LEFT JOIN commerce.wholesale_purchases p ON p.environment=l.environment AND p.id=l.purchase_id
    LEFT JOIN commerce.wholesale_purchase_orders o ON o.environment=p.environment AND o.id=p.purchase_order_id
    LEFT JOIN commerce.wholesale_suppliers s ON s.environment=p.environment AND s.id=p.supplier_id
    WHERE l.environment=$1 AND ($5='all' OR COALESCE(l.vehicle_type,'unknown')=$5)
  ), relevant_trips AS (
    SELECT DISTINCT link.environment,link.group_id
    FROM base_lots l
    JOIN commerce.wholesale_purchase_group_purchases link
      ON link.environment=l.environment AND link.purchase_id=l.purchase_id
    WHERE l.purchase_status<>'cancelled'
  ), purchase_quantities AS (
    -- The denominator includes catalog purchases and other vehicle types on the same trip.
    SELECT link.environment,link.group_id,p.id purchase_id,p.stock_applied,
      COALESCE(sum(COALESCE(i.accepted_quantity,i.quantity)),0) quantity
    FROM relevant_trips t
    JOIN commerce.wholesale_purchase_group_purchases link
      ON link.environment=t.environment AND link.group_id=t.group_id
    JOIN commerce.wholesale_purchases p ON p.environment=link.environment AND p.id=link.purchase_id
    LEFT JOIN commerce.wholesale_purchase_lines i ON i.environment=p.environment AND i.purchase_id=p.id
    WHERE p.status<>'cancelled'
    GROUP BY link.environment,link.group_id,p.id,p.stock_applied
  ), trip_quantities AS (
    SELECT p.*,sum(quantity) OVER trip tires,bool_or(NOT stock_applied) OVER trip pending_receipt,
      sum(quantity) OVER (trip ORDER BY purchase_id ROWS UNBOUNDED PRECEDING) cumulative_quantity
    FROM purchase_quantities p WINDOW trip AS (PARTITION BY environment,group_id)
  ), trip_expenses AS (
    SELECT link.environment,link.group_id,sum(e.amount) amount
    FROM relevant_trips t
    JOIN commerce.wholesale_purchase_group_expenses link
      ON link.environment=t.environment AND link.group_id=t.group_id
    JOIN commerce.matriz_expenses e ON e.environment=link.environment AND e.id=link.expense_id
    WHERE e.deleted_at IS NULL
    GROUP BY link.environment,link.group_id
  ), purchase_shares AS (
    SELECT q.*,g.status trip_status,
      'VC-'||lpad(g.group_number::text,GREATEST(4,length(g.group_number::text)),'0') trip_code,
      COALESCE(e.amount,0) expenses,
      -- Round cumulative shares so that the cents assigned across purchases match the expense.
      COALESCE(round(e.amount*q.cumulative_quantity/NULLIF(q.tires,0),2)
        -round(e.amount*(q.cumulative_quantity-q.quantity)/NULLIF(q.tires,0),2),0) lot_share
    FROM trip_quantities q
    JOIN commerce.wholesale_purchase_groups g ON g.environment=q.environment AND g.id=q.group_id
    LEFT JOIN trip_expenses e ON e.environment=q.environment AND e.group_id=q.group_id
  ), trip_costs AS (
    SELECT s.*,s.lot_share/NULLIF(s.quantity,0) unit_share FROM purchase_shares s
  ), lots AS (
    SELECT l.*,t.group_id IS NOT NULL trip_linked,
      COALESCE(t.trip_status='open' OR t.pending_receipt,false) trip_provisional,
      COALESCE(t.unit_share,0) trip_unit_share,COALESCE(t.lot_share,0) trip_lot_share,
      l.unit_cost+COALESCE(t.unit_share,0) full_unit_cost,
      l.remaining_cost+COALESCE(round(t.lot_share*l.quantity_on_hand/NULLIF(t.quantity,0),2),0) full_remaining_cost,
      CASE WHEN $6::boolean AND t.group_id IS NOT NULL THEN jsonb_build_object(
        'id',t.group_id,'code',t.trip_code,'status',t.trip_status,'expenses',t.expenses,'tires',t.tires) END trip
    FROM base_lots l
    LEFT JOIN trip_costs t ON t.environment=l.environment AND t.purchase_id=l.purchase_id
  ), filtered AS (
    SELECT * FROM lots WHERE ($2='all' OR status=$2)
      AND ($3='' OR strpos(lower(lot_code||' '||description||' '||COALESCE(purchase_code,'')),lower($3))>0)
  ), page AS (SELECT * FROM filtered ORDER BY created_at DESC,id DESC LIMIT 25 OFFSET $4)
  SELECT jsonb_build_object('rows',COALESCE((SELECT jsonb_agg(page ORDER BY created_at DESC,id DESC) FROM page),'[]'),
    'total',(SELECT count(*) FROM filtered),'page_size',25,
    'summary',(SELECT jsonb_build_object('open_lots',count(*) FILTER (WHERE status='open'),
      'available_quantity',COALESCE(sum(available_quantity),0),'remaining_cost',COALESCE(sum(remaining_cost),0),
      'full_remaining_cost',COALESCE(sum(full_remaining_cost),0)) FROM lots),
    'as_of',now()) payload`,
  [env.FAREJADOR_ENV, filters.status ?? 'open', filters.search ?? '', ((filters.page ?? 1) - 1) * 25, filters.vehicle_type ?? 'all', canViewTrip]);
  return result.rows[0].payload;
}

export async function listTireLotMovements(filters: { lot_id?: string; page?: number; vehicle_type?: string } = {}, db: Pool = defaultPool) {
  const result = await db.query(`WITH filtered AS (
    SELECT m.id,m.lot_id,m.source,m.quantity_delta,m.cost_delta,m.occurred_at,to_jsonb(m)->>'order_id' order_id,
      to_jsonb(m)->>'transfer_id' transfer_id,
      'LT-'||lpad(l.lot_number::text,6,'0') lot_code,
      CASE WHEN o.id IS NOT NULL THEN 'OC-'||to_char(o.created_at AT TIME ZONE 'America/Sao_Paulo','YYYY')
        ||'-'||lpad(o.order_number::text,6,'0') ELSE left(p.id::text,8) END purchase_code
    FROM commerce.tire_lot_movements m
    JOIN commerce.tire_lots l ON l.environment=m.environment AND l.id=m.lot_id
    LEFT JOIN commerce.wholesale_purchases p ON p.environment=l.environment AND p.id=l.purchase_id
    LEFT JOIN commerce.wholesale_purchase_orders o ON o.environment=p.environment AND o.id=p.purchase_order_id
    WHERE m.environment=$1 AND ($2::uuid IS NULL OR m.lot_id=$2)
      AND ($4='all' OR COALESCE(l.vehicle_type,'unknown')=$4)
  ), page AS (SELECT * FROM filtered ORDER BY occurred_at DESC,id DESC LIMIT 25 OFFSET $3)
  SELECT jsonb_build_object('rows',COALESCE((SELECT jsonb_agg(page ORDER BY occurred_at DESC,id DESC) FROM page),'[]'),
    'total',(SELECT count(*) FROM filtered),'page_size',25) payload`,
  [env.FAREJADOR_ENV, filters.lot_id ?? null, ((filters.page ?? 1) - 1) * 25, filters.vehicle_type ?? 'all']);
  return result.rows[0].payload;
}

export async function listLotSeparationSources(search: string, db: Pool = defaultPool) {
  const result = await db.query(`SELECT id,measure,brand,tire_condition,unit_cost,quantity_on_hand,
    quantity_on_hand-quantity_reserved available_quantity
    FROM commerce.wholesale_stock WHERE environment=$1 AND quantity_on_hand>quantity_reserved
      AND ($2='' OR strpos(lower(measure||' '||COALESCE(brand,'')),lower($2))>0)
    ORDER BY measure,brand,tire_condition LIMIT 50`, [env.FAREJADOR_ENV, search]);
  return { rows: result.rows };
}

export async function getTireLotPurchase(id: string, db: Pool = defaultPool) {
  const result = await db.query(`SELECT p.*,s.name supplier_name,s.deleted_at supplier_archived_at,
    CASE WHEN o.id IS NOT NULL THEN 'OC-'||to_char(o.created_at AT TIME ZONE 'America/Sao_Paulo','YYYY')
      ||'-'||lpad(o.order_number::text,6,'0') END order_code,
    COALESCE((SELECT sum(COALESCE(i.accepted_quantity,i.quantity)) FROM commerce.wholesale_purchase_lines i
      WHERE i.environment=p.environment AND i.purchase_id=p.id),0)::int items_count,
    COALESCE((SELECT jsonb_agg(pi ORDER BY pi.installment_number) FROM commerce.wholesale_purchase_installments pi
      WHERE pi.environment=p.environment AND pi.purchase_id=p.id),'[]') installments,
    COALESCE((SELECT jsonb_agg(i) FROM commerce.wholesale_purchase_lines i
      WHERE i.environment=p.environment AND i.purchase_id=p.id),'[]') items
    FROM commerce.tire_lots l
    JOIN commerce.wholesale_purchases p ON p.environment=l.environment AND p.id=l.purchase_id
    JOIN commerce.wholesale_suppliers s ON s.environment=p.environment AND s.id=p.supplier_id
    LEFT JOIN commerce.wholesale_purchase_orders o ON o.environment=p.environment AND o.id=p.purchase_order_id
    WHERE l.environment=$1 AND l.id=$2`, [env.FAREJADOR_ENV, id]);
  return result.rows[0] ?? null;
}
