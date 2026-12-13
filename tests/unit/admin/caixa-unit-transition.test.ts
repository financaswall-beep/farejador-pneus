import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const load = (file: string) => readFileSync('painel/public/' + file, 'utf8');

function boot(entry: string | null, authenticated = false) {
  const cover = { hidden: false };
  const shell = { inert: true };
  const label = { textContent: '' };
  const focus = vi.fn(() => {
    expect(shell.inert).toBe(false);
    expect(cover.hidden).toBe(true);
  });
  const nodes = new Map<string, object>([
    ['unit-transition', cover], ['unit-transition-label', label],
    ['login-view', { classList: { contains: () => authenticated } }], ['caixa-username', { focus }],
  ]);
  const getItem = vi.fn(() => entry);
  const document = {
    getElementById: (id: string) => nodes.get(id),
    querySelector: (selector: string) => selector === '.caixa-shell' ? shell : null,
  };
  const window = {} as { Caixa: { unitTransition: { show(name: string): void; finish(): void } } };
  runInNewContext(load('caixa-transition.js'), { window, document, sessionStorage: { getItem } });
  return { cover, shell, label, focus, getItem, layer: window.Caixa.unitTransition };
}

describe('Transição entre unidades na Operação', () => {
  it('cobre o Caixa e o login no HTML antes de carregar as telas', () => {
    const html = load('caixa.html');
    const layer = html.indexOf('<div id="unit-transition">');
    const main = html.indexOf('<main class="caixa-shell" inert>');
    const script = html.indexOf('<script defer blocking="render" src="/operacao/caixa-transition.js');
    expect(layer).toBeGreaterThan(0);
    expect(main).toBeGreaterThan(layer);
    expect(script).toBeGreaterThan(0);
    expect(script).toBeLessThan(html.indexOf('/operacao/caixa-core.js'));
    expect(main).toBeLessThan(html.indexOf('id="login-view"'));
    expect(html.slice(layer, main)).toContain('href="/login"');
    expect(load('caixa-transition.css')).toMatch(/#unit-transition:not\(\[hidden\]\).*\.caixa-shell\s*\{\s*visibility:hidden/);
  });

  it('usa só o nome como texto, sem consumir a transferência ou abrir o formulário', () => {
    const name = 'Loja <Centro> & Sul';
    const { cover, shell, label, focus, getItem, layer } = boot(JSON.stringify({ store_name: name }), true);
    expect(getItem).toHaveBeenCalledWith('farejador_operation_entry');
    expect(label.textContent).toBe('Abrindo Loja <Centro> & Sul…');
    expect(cover.hidden).toBe(false);
    expect(shell.inert).toBe(true);
    layer.finish();
    expect(cover.hidden).toBe(true);
    expect(shell.inert).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    layer.show('Filial');
    expect(label.textContent).toBe('Abrindo Filial…');
    expect(cover.hidden).toBe(false);
    expect(shell.inert).toBe(true);
  });

  it.each([null, '{', '{"store_name":23}'])('mantém uma saída para o login sem nome válido (%s)', entry => {
    const { label, focus, layer } = boot(entry);
    expect(label.textContent).toBe('Abrindo unidade…');
    layer.finish();
    expect(focus).toHaveBeenCalledOnce();
  });
});
