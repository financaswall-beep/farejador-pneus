import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { partnerScreen } from './helpers/partner-simple-dom.js';

const source = readFileSync('painel/public/caixa-partner-orientation.js', 'utf8');
const pref = 'farejador.partner.device.orientation';
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function setup() {
  const s = partnerScreen();
  s.storage.set('role', 'funcionario');
  const ctx = s.context as any;
  const doc = ctx.document;
  const events = new Map<string, () => void>();
  doc.addEventListener = (name: string, fn: () => void) => events.set(name, fn);
  doc.documentElement.requestFullscreen = vi.fn(async () => { doc.fullscreenElement = doc.documentElement; events.get('fullscreenchange')?.(); });
  doc.exitFullscreen = vi.fn(async () => { doc.fullscreenElement = null; events.get('fullscreenchange')?.(); });
  const orientation = { lock: vi.fn(async (_: string) => {}), unlock: vi.fn() };
  ctx.window.screen = { orientation };
  ctx.window.matchMedia = vi.fn(() => ({ matches: false }));
  runInNewContext(source, ctx);
  function open() {
    s.C.partnerOrientation.start();
    s.C.partnerHome.sync('partner-profile');
    const select = s.root.querySelectorAll('select')[0];
    const message = s.root.querySelectorAll('p').find((x: any) => x.id === 'partner-orientation-status')!;
    const choose = async (value: string) => { select.value = value; await s.button('Aplicar orientação').click(); await settle(); };
    return { select, message, choose };
  }
  return { ...s, ctx, doc, orientation, events, open };
}

describe('orientação do aparelho no perfil do parceiro', () => {
  it('começa automática para funcionário e não busca configurações da loja', () => {
    const f = setup(); f.C.partnerData.api = vi.fn(); const ui = f.open();
    expect(ui.select.value).toBe('auto');
    expect(ui.message.dataset.state).toBe('auto');
    expect(f.C.partnerData.api).not.toHaveBeenCalled();
    expect(f.orientation.lock).not.toHaveBeenCalled();
    expect(f.doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
  });
  it('aplica em pé pelo gesto e devolve apenas a tela cheia adquirida pelo app', async () => {
    const f = setup(); const ui = f.open(); await ui.choose('portrait');
    expect(f.orientation.lock).toHaveBeenCalledWith('portrait');
    expect(ui.message.dataset.state).toBe('locked');
    expect(f.storage.get(pref)).toBe('portrait');
    await ui.choose('auto');
    expect(f.doc.exitFullscreen).toHaveBeenCalledTimes(1);
    expect(f.orientation.unlock).toHaveBeenCalledTimes(1);
    expect(ui.message.dataset.state).toBe('auto');
  });
  it('respeita a tela cheia que já existia e libera a orientação ao sair da sessão', async () => {
    const f = setup(); const ui = f.open();
    f.doc.fullscreenElement = f.doc.documentElement; await ui.choose('landscape');
    expect(f.orientation.lock).toHaveBeenCalledWith('landscape');
    f.C.partnerOrientation.reset();
    expect(f.doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
    expect(f.doc.exitFullscreen).not.toHaveBeenCalled();
    expect(f.orientation.unlock).toHaveBeenCalledTimes(1);
    expect(f.storage.get(pref)).toBe('landscape');
  });
  it('lembra a escolha após recarregar, sem entrar automaticamente em tela cheia na aba', () => {
    const f = setup(); f.storage.set(pref, 'portrait'); const ui = f.open();
    expect(ui.select.value).toBe('portrait');
    expect(ui.message.dataset.state).toBe('unlocked');
    expect(f.orientation.lock).not.toHaveBeenCalled();
    expect(f.doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
  });
  it('reaplica no app instalado e também funciona se o pedido de tela cheia for recusado', async () => {
    const f = setup(); f.ctx.window.matchMedia.mockReturnValue({ matches: true }); f.storage.set(pref, 'portrait');
    const ui = f.open(); await settle();
    expect(f.orientation.lock).toHaveBeenCalledWith('portrait');
    expect(f.doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
    expect(ui.message.dataset.state).toBe('locked');
    f.ctx.window.matchMedia.mockReturnValue({ matches: false });
    f.doc.documentElement.requestFullscreen.mockRejectedValueOnce(new Error('fullscreen denied'));
    await ui.choose('landscape');
    expect(f.orientation.lock).toHaveBeenLastCalledWith('landscape');
    expect(ui.message.dataset.state).toBe('locked');
  });
  it('informa quando não há suporte ou o navegador recusa e não afirma que fixou', async () => {
    const f = setup(); const ui = f.open(); f.ctx.window.screen.orientation = {};
    await ui.choose('portrait');
    expect(ui.message.dataset.state).toBe('unlocked'); expect(ui.message.textContent).toContain('não conseguiu');
    expect(f.doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
    f.ctx.window.screen.orientation = f.orientation;
    f.orientation.lock.mockRejectedValueOnce(new Error('rejected')); await ui.choose('portrait');
    expect(ui.message.dataset.state).toBe('unlocked'); expect(f.doc.exitFullscreen).toHaveBeenCalledTimes(1);
    expect(f.root.textContent).toContain('Central de Controle'); expect(f.root.textContent).toContain('Giro automático');
  });
  it('encerra a trava e mantém a preferência quando o usuário sai de tela cheia', async () => {
    const f = setup(); const ui = f.open(); await ui.choose('portrait');
    f.doc.fullscreenElement = null; f.events.get('fullscreenchange')?.();
    expect(ui.message.dataset.state).toBe('unlocked'); expect(f.orientation.unlock).toHaveBeenCalledTimes(1);
    expect(f.doc.documentElement.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(f.storage.get(pref)).toBe('portrait');
  });
  it('libera uma solicitação pendente que termina após o logout', async () => {
    const f = setup(); let done!: () => void;
    f.orientation.lock.mockImplementationOnce(() => new Promise<void>(resolve => { done = resolve; }));
    const ui = f.open(); await ui.choose('portrait');
    f.setSession(''); f.C.partnerOrientation.reset(); done(); await settle();
    expect(f.orientation.unlock).toHaveBeenCalledTimes(1); expect(f.doc.fullscreenElement).toBeNull();
  });
  it('ignora pedidos antigos de entrar em tela cheia quando a sessão termina antes da resposta', async () => {
    const f = setup(); let done!: () => void;
    f.doc.documentElement.requestFullscreen.mockImplementationOnce(() => new Promise<void>(resolve => { done = () => { f.doc.fullscreenElement = f.doc.documentElement; resolve(); }; }));
    const ui = f.open(); await ui.choose('portrait');
    f.setSession(''); f.C.partnerOrientation.reset(); done(); await settle();
    expect(f.orientation.lock).not.toHaveBeenCalled(); expect(f.doc.exitFullscreen).toHaveBeenCalledTimes(1);
  });
  it('ignora a preferência no contexto da Matriz', () => {
    const f = setup(); f.storage.set(pref, 'portrait'); f.C.isPartner = () => false;
    f.ctx.window.matchMedia.mockReturnValue({ matches: true }); f.C.partnerOrientation.start();
    expect(f.orientation.lock).not.toHaveBeenCalled(); expect(f.doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
  });
});
