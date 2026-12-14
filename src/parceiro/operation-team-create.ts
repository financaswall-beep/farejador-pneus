import type { PartnerJobRole } from './job-role.js';
import type { PartnerContext, PartnerPermissions } from './auth.js';
import { createPartnerFuncionario } from './queries.js';

export async function createPartnerOperationMember(ctx: PartnerContext, input: {
  name: string; username: string; password: string;
  role: PartnerJobRole;
}) {
  const permissions: PartnerPermissions = {
    minhas_vendas: input.role === 'vendedor', faturamento: false, comissoes_equipe: false,
    vendas: input.role === 'vendedor', estoque: input.role === 'estoque',
    pedidos: false, clientes: false, entregas: input.role === 'entregador',
    retiradas: false, batepapo: false, resumo: false, financeiro: false,
    compras: input.role === 'estoque', colaboradores: false, catalogo: input.role === 'estoque',
  };
  return createPartnerFuncionario(
    ctx, input.name, input.username, input.password, permissions, undefined, input.role,
  );
}
