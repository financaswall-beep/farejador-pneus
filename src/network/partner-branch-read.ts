import type { PoolClient } from 'pg';
import { assertPartnerCommercialTerms, type PartnerCommercialModel } from '../admin/painel/partner-commercial-terms.js';
import { normalizeCheckoutPhone } from '../shared/phone.js';
import { readWeeklyStoreHours } from '../shared/weekly-store-hours.js';
import { resolveNetworkMunicipality } from './municipality-catalog.js';

export type BranchScope = { company: string; person: string };
type Branch = {
  id: string; partner_unit_id: string; name: string; company: string; slug: string;
  address: string; city: string; phone: string; accepts_network_orders: boolean;
  status: 'pending' | 'approved' | 'rejected'; reason: string | null;
  created_at: Date; reviewed_at: Date | null;
};
type Readiness = Branch & {
  active: boolean; confirmed: boolean; hours: unknown; coverage: string[]; owner_ready: boolean;
  service_ready: boolean; stock: boolean; model: PartnerCommercialModel;
  percent: number | null; fee: number | null;
};

function blockers(r: Readiness) {
  const reasons: string[] = [];
  if (!r.active) reasons.push('Ativar a empresa e a filial.');
  if (!r.owner_ready) reasons.push('Vincular um proprietário com acesso ativo.');
  if (!r.confirmed || !resolveNetworkMunicipality(r.city) || !normalizeCheckoutPhone(r.phone)) {
    reasons.push('Confirmar o endereço completo, município e telefone da loja.');
  }
  if (!r.coverage.some(city => resolveNetworkMunicipality(city))) reasons.push('Definir a área de atendimento.');
  if (!readWeeklyStoreHours(r.hours)?.length) reasons.push('Cadastrar horários de atendimento por dia.');
  if (!r.service_ready) reasons.push('Conferir modalidade, coordenadas e raio de entrega.');
  if (!r.stock) reasons.push('Cadastrar pneu vinculado ao catálogo com preço e saldo livre após reservas.');
  try {
    assertPartnerCommercialTerms({ commercial_model:r.model, commission_percent:r.percent, monthly_fee:r.fee });
  } catch {
    reasons.push('Conferir o contrato comercial da empresa com a Matriz.');
  }
  return reasons;
}

// O parceiro precisa ter um vínculo de proprietário ativo na empresa E na filial.
// A Matriz recebe a mesma projeção mínima, sem cadastro pessoal nem valores do contrato.
export async function readBranches(db: PoolClient, env: string, scope: BranchScope | null,
  id: string | null = null, lock = false) {
  const { rows } = await db.query<Readiness>(
    `SELECT b.id,b.status,b.reason,b.created_at,b.reviewed_at,b.partner_unit_id,
        pu.slug,pu.display_name AS name,pu.accepts_network_orders,pu.address_city AS city,pu.phone,
        COALESCE(NULLIF(concat_ws(', ',pu.address_street,pu.address_number,pu.address_neighborhood),''),pu.address) AS address,
        COALESCE(c.trade_name,c.legal_name) AS company,
        c.status='active' AND pu.status='active' AND u.is_active AS active,
        pu.address_confirmed_at IS NOT NULL AND NULLIF(trim(pu.address_street),'') IS NOT NULL
          AND NULLIF(trim(pu.address_number),'') IS NOT NULL AND NULLIF(trim(pu.address_neighborhood),'') IS NOT NULL AS confirmed,
        pu.opening_hours_weekly AS hours,
        (pu.service_mode='pickup' OR (pu.service_mode IN ('both','delivery') AND pu.delivery_radius_km>0
          AND pu.latitude BETWEEN -90 AND 90 AND pu.longitude BETWEEN -180 AND 180)) AS service_ready,
        c.commercial_model AS model,c.commission_percent::float8 AS percent,c.monthly_fee::float8 AS fee,
        ARRAY(SELECT DISTINCT uc.municipio FROM network.unit_coverage uc WHERE uc.unit_id=u.id
          AND uc.environment=pu.environment::text) AS coverage,
        EXISTS (SELECT FROM network.partner_access_tokens t JOIN network.partner_people p
          ON p.id=t.person_id AND p.environment=t.environment AND p.revoked_at IS NULL AND p.password_hash IS NOT NULL
          WHERE t.environment=pu.environment AND t.partner_unit_id=pu.id AND t.role='owner'
            AND t.revoked_at IS NULL AND t.access_suspended_at IS NULL) AS owner_ready,
        EXISTS (SELECT FROM commerce.partner_stock_levels s
          JOIN commerce.products product ON product.id=s.product_id AND product.environment=s.environment
           AND product.deleted_at IS NULL AND product.product_type='tire'
          WHERE s.unit_id=u.id AND s.environment=pu.environment AND s.deleted_at IS NULL
            AND s.is_tracked AND s.tire_condition IS NOT NULL AND s.sale_price>0
            AND s.quantity_on_hand>COALESCE(s.quantity_reserved,0)) AS stock
      FROM network.partner_branch_requests b
      JOIN network.partner_units pu ON pu.id=b.partner_unit_id AND pu.partner_id=b.partner_id
        AND pu.environment=b.environment AND pu.deleted_at IS NULL
      JOIN network.partners c ON c.id=b.partner_id AND c.environment=b.environment AND c.deleted_at IS NULL
      JOIN core.units u ON u.id=pu.unit_id AND u.environment=pu.environment
     WHERE b.environment=$1 AND ($2::uuid IS NULL OR b.id=$2)
       AND ($3::uuid IS NULL OR (b.partner_id=$3 AND pu.status='active' AND u.is_active
         AND EXISTS (SELECT FROM network.partner_access_tokens t WHERE t.environment=b.environment
           AND t.partner_unit_id=pu.id AND t.person_id=$4 AND t.role='owner'
           AND t.revoked_at IS NULL AND t.access_suspended_at IS NULL)))
     ORDER BY (b.status='pending') DESC,b.created_at DESC
     ${lock ? 'FOR UPDATE OF b,pu' : ''}`,
    [env,id,scope?.company ?? null,scope?.person ?? null],
  );
  return rows.map(r => ({
    id:r.id, partner_unit_id:r.partner_unit_id, company:r.company, name:r.name, slug:r.slug, address:r.address,
    city:r.city, phone:r.phone, accepts_network_orders:r.accepts_network_orders, status:r.status, reason:r.reason,
    created_at:r.created_at, reviewed_at:r.reviewed_at, blockers:blockers(r),
  }));
}
