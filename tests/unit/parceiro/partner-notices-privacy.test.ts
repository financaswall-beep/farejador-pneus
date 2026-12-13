import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, it, vi } from 'vitest';

function portal() {
  const events: string[] = [];
  const sandbox = {
    window: { PARCEIRO_MODULES: {} as Record<string, () => any> },
    EventSource: class {
      constructor(url: string) { events.push(url); }
      addEventListener() {}
    },
  };
  for (const name of ['core', 'foto']) {
    vm.runInNewContext(readFileSync('parceiro/public/app.' + name + '.js', 'utf8'), sandbox);
  }
  const { core, foto } = sandbox.window.PARCEIRO_MODULES;
  return { core: core!(), foto: foto!(), events };
}

it('abrir Avisos pede apenas a fila de fotos e respeita a autorização da unidade', () => {
  const { core } = portal();
  const context = {
    canSee: vi.fn().mockReturnValue(false), loadPhotoRequests: vi.fn(), $nextTick: vi.fn(),
    sidebarCollapsed: true, startChatPolling: vi.fn(), stopChatPolling: vi.fn(),
  };
  core.goToSection.call(context, 'batepapo');
  expect(context.loadPhotoRequests).not.toHaveBeenCalled();
  context.canSee.mockReturnValue(true);
  core.goToSection.call(context, 'batepapo');
  expect(context.loadPhotoRequests).toHaveBeenCalledOnce();
  expect(context.startChatPolling).not.toHaveBeenCalled();
});

it('a conexão de avisos é exclusiva dos pedidos de foto', async () => {
  const { foto, events } = portal();
  const api = vi.fn().mockResolvedValue({ ticket: 'temporario' });
  await foto.startPhotoSse.call({ slug: 'unidade', api });
  expect(api).toHaveBeenCalledWith('photo-requests/stream-ticket', { method: 'POST' });
  expect(events).toEqual(['/parceiro/unidade/api/photo-requests/stream?ticket=temporario']);
});
