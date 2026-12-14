import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const load = (file: string) => readFileSync('painel/public/' + file, 'utf8');

function boot(entry: string | null) {
  const cover = { hidden: false };
  const shell = { inert: true };
  const label = { textContent: '' };
  const nodes = new Map<string, object>([
    ['unit-transition', cover], ['unit-transition-label', label],
  ]);
  const getItem = vi.fn(() => entry);
  const document = {
    getElementById: (id: string) => nodes.get(id),
    querySelector: (selector: string) => selector === '.caixa-shell' ? shell : null,
  };
  const window = {} as { Caixa: { unitTransition: { show(name: string): void; finish(): void } } };
  runInNewContext(load('caixa-transition.js'), { window, document, sessionStorage: { getItem } });
  return { cover, shell, label, getItem, layer: window.Caixa.unitTransition };
}

describe('Transição entre unidades na Operação', () => {
  it('cobre o Caixa no HTML antes de carregar as telas e não inclui formulário local', () => {
    const html = load('caixa.html');
    const layer = html.indexOf('<div id="unit-transition">');
    const main = html.indexOf('<main class="caixa-shell" inert>');
    const script = html.indexOf('<script defer blocking="render" src="/operacao/caixa-transition.js');
    expect(layer).toBeGreaterThan(0);
    expect(main).toBeGreaterThan(layer);
    expect(script).toBeGreaterThan(0);
    expect(script).toBeLessThan(html.indexOf('/operacao/caixa-core.js'));
    expect(main).toBeLessThan(html.indexOf('id="session-view"'));
    expect(html).not.toContain('id="login-view"');
    expect(html.slice(layer, main)).toContain('href="/login?operacao=1"');
    expect(load('caixa-transition.css')).toMatch(/#unit-transition:not\(\[hidden\]\).*\.caixa-shell\s*\{\s*visibility:hidden/);
  });

  it('usa só o nome como texto, sem consumir a transferência ou abrir o formulário', () => {
    const name = 'Loja <Centro> & Sul';
    const { cover, shell, label, getItem, layer } = boot(JSON.stringify({ store_name: name }));
    expect(getItem).toHaveBeenCalledWith('farejador_operation_entry');
    expect(label.textContent).toBe('Abrindo Loja <Centro> & Sul…');
    expect(cover.hidden).toBe(false);
    expect(shell.inert).toBe(true);
    layer.finish();
    expect(cover.hidden).toBe(true);
    expect(shell.inert).toBe(false);
    layer.show('Filial');
    expect(label.textContent).toBe('Abrindo Filial…');
    expect(cover.hidden).toBe(false);
    expect(shell.inert).toBe(true);
  });

  it.each([null, '{', '{"store_name":23}'])('mantém a cobertura sem nome válido (%s)', entry => {
    const { label, cover, shell } = boot(entry);
    expect(label.textContent).toBe('Abrindo unidade…');
    expect(cover.hidden).toBe(false);
    expect(shell.inert).toBe(true);
  });
});
