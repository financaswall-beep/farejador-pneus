import type { PartnerJobRole } from './job-role.js';
import { pool as defaultPool } from '../persistence/db.js';
import { withTeamTransaction } from './team-transaction.js';
import type { PartnerContext, PartnerPermissions } from './auth.js';
import {
  getPartnerOperationCommissionRule, getPartnerOperationCompensation,
  type PartnerCommissionRuleInput, type PartnerCompensationInput,
  writePartnerOperationCommissionRule, writePartnerOperationCompensation,
} from './operation-team.js';
import {
  getPartnerOperationPermissions, writePartnerOperationPermissions,
} from './operation-team-permissions.js';

export async function savePartnerOperationConfiguration(ctx: PartnerContext, tokenId: string, input: {
  sections?: ('access' | 'compensation' | 'commission')[];
  job_role: PartnerJobRole;
  permissions: Partial<PartnerPermissions>;
  compensation: PartnerCompensationInput;
  commission: PartnerCommissionRuleInput;
}, db = defaultPool) {
  await withTeamTransaction(db, async client => {
    // Clientes anteriores enviavam o formulário inteiro. Nos atuais uma edição de
    // salário não pode restaurar permissões ou comissões de outra aba.
    const sections = new Set(input.sections ?? ['access', 'compensation', 'commission']);
    if (sections.has('access')) {
      await writePartnerOperationPermissions(ctx, tokenId, input.permissions, input.job_role, client);
    }
    if (sections.has('compensation')) {
      await writePartnerOperationCompensation(ctx, tokenId, input.compensation, client);
    }
    if (sections.has('commission')) {
      await writePartnerOperationCommissionRule(ctx, tokenId, input.commission, client);
    }
  });

  const [permissions, compensation, commission] = await Promise.all([
    getPartnerOperationPermissions(ctx, tokenId, db),
    getPartnerOperationCompensation(ctx, tokenId, db),
    getPartnerOperationCommissionRule(ctx, tokenId, db),
  ]);
  if (!permissions || !compensation || !commission) throw new Error('collaborator_not_found');
  return { saved: true, permissions, compensation, commission };
}
