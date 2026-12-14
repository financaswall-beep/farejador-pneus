import type { Pool } from 'pg';
import { z } from 'zod';
import { partnerActor } from './actor.js';
import type { PartnerContext } from './auth.js';
import type { PartnerServiceMode } from './queries.js';

const coordinates = z.union([
  z.object({latitude:z.number().min(-90).max(90),longitude:z.number().min(-180).max(180)}),
  z.object({latitude:z.null(),longitude:z.null()}),
]);
export type StoreCoordinates = z.infer<typeof coordinates>;

// O app e o clássico já enviam as duas modalidades. A ausência do pino mantém
// as coordenadas atuais e dois nulos removem a localização explicitamente.
export const configAtendimentoSchema = z.object({
  faz_entrega: z.boolean(),
  tem_retirada: z.boolean(),
  delivery_radius_km: z.number().positive().max(9999.99).nullable().optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
}).refine(d => d.faz_entrega || d.tem_retirada, {
  message: 'Marque pelo menos uma opção (entrega ou retirada).', path: ['faz_entrega'],
}).transform(({latitude,longitude,...fields},ctx) => {
  if (latitude === undefined && longitude === undefined) return {...fields,point:undefined};
  const result = coordinates.safeParse({latitude,longitude});
  if (!result.success) {
    ctx.addIssue({code:'custom',path:['latitude'],message:'Informe latitude e longitude válidas ou limpe os dois campos.'});
    return z.NEVER;
  }
  return {...fields,point:result.data};
});

type ServiceSettings = {
  service_mode: PartnerServiceMode;
  delivery_radius_km: number | null;
  latitude: number | null;
  longitude: number | null;
};

// A escrita e a auditoria são atômicas. Nenhum ponto de cliente ou localização
// anterior é copiado para a auditoria. A chave comercial pertence à Matriz.
export async function saveStoreService(pool: Pool, ctx: PartnerContext, mode: PartnerServiceMode,
  radius: number | null | undefined, point?: StoreCoordinates) {
  if (ctx.role !== 'owner') throw new Error('partner_forbidden_owner_only');
  const pin = coordinates.optional().parse(point);
  const result = await pool.query<ServiceSettings>(
    `WITH prior AS (
       SELECT id,latitude,longitude FROM network.partner_units
        WHERE id=$1 AND environment=$2 AND partner_id=$3 AND unit_id=$4 AND deleted_at IS NULL FOR UPDATE
     ), saved AS (
       UPDATE network.partner_units pu
          SET service_mode=$5,
              delivery_radius_km=CASE WHEN $5='pickup' THEN NULL WHEN $6 THEN $7::numeric ELSE pu.delivery_radius_km END,
              latitude=CASE WHEN $8 THEN $9::numeric ELSE pu.latitude END,
              longitude=CASE WHEN $8 THEN $10::numeric ELSE pu.longitude END
         FROM prior WHERE pu.id=prior.id AND pu.environment=$2
       RETURNING pu.id,pu.service_mode,pu.delivery_radius_km::float8,pu.latitude::float8,pu.longitude::float8,
         (pu.latitude,pu.longitude) IS DISTINCT FROM (prior.latitude,prior.longitude) AS moved
     ), logged AS (
       INSERT INTO audit.events(environment,domain,entity_table,entity_id,event_type,actor_label,payload_after)
       SELECT $2,'partner_config','network.partner_units',id,'partner_store_coordinates_updated',$11,
              jsonb_build_object('configured',latitude IS NOT NULL AND longitude IS NOT NULL)
         FROM saved WHERE moved
     )
     SELECT service_mode,delivery_radius_km,latitude,longitude FROM saved`,
    [ctx.partnerUnitId,ctx.environment,ctx.partnerId,ctx.unitId,mode,radius !== undefined,radius ?? null,
      pin !== undefined,pin?.latitude ?? null,pin?.longitude ?? null,partnerActor(ctx)],
  );
  return { updated:result.rowCount === 1, ...result.rows[0] };
}
