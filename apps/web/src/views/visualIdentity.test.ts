import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AgentAppearance, parseAppearance, readAppearance, saveAppearance, subscribeAppearance } from './visualIdentity.tsx';

const chosen: AgentAppearance = { icon: 'search', color: 'rose' };
const other: AgentAppearance = { icon: 'tasks', color: 'blue' };

function storageFixture() {
  const values = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      values.delete(key);
    }),
  };
  const events = new EventTarget();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', events);
  return { values, storage, events };
}

afterEach(() => vi.unstubAllGlobals());

describe('browser appearance storage', () => {
  it('applies and resets the session choice when writes fail but reads remain available', () => {
    const { values, storage } = storageFixture();
    values.set('agents-pool-identity:write-denied', JSON.stringify(other));
    storage.setItem.mockImplementation(() => {
      throw new Error('Quota exceeded');
    });
    storage.removeItem.mockImplementation(() => {
      throw new Error('Writes denied');
    });
    const notify = vi.fn();
    const unsubscribe = subscribeAppearance(notify);
    expect(saveAppearance('write-denied', chosen)).toBe(false);
    expect(parseAppearance(readAppearance('write-denied'), 'codex')).toEqual(chosen);
    expect(saveAppearance('write-denied', null)).toBe(false);
    expect(readAppearance('write-denied')).toBeNull();
    expect(parseAppearance(readAppearance('write-denied'), 'codex')).toEqual({ icon: 'terminal', color: 'teal' });
    expect(values.get('agents-pool-identity:write-denied')).toBe(JSON.stringify(other));
    expect(notify).toHaveBeenCalledTimes(2);
    unsubscribe();
    saveAppearance('write-denied', chosen);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('replaces the temporary choice when persistent writes recover', () => {
    const { values, storage } = storageFixture();
    storage.setItem.mockImplementationOnce(() => {
      throw new Error('Temporary storage failure');
    });
    expect(saveAppearance('recovery', chosen)).toBe(false);
    expect(saveAppearance('recovery', other)).toBe(true);
    expect(readAppearance('recovery')).toBe(JSON.stringify(other));
    expect(values.get('agents-pool-identity:recovery')).toBe(JSON.stringify(other));
    expect(saveAppearance('recovery', null)).toBe(true);
    expect(readAppearance('recovery')).toBeNull();
  });

  it('refreshes a temporary choice on relevant cross-tab changes and ignores unrelated stores', () => {
    const { values, storage, events } = storageFixture();
    storage.setItem.mockImplementation(() => {
      throw new Error('Writes denied');
    });
    saveAppearance('cross-tab', chosen);
    const notify = vi.fn();
    const unsubscribe = subscribeAppearance(notify);
    values.set('agents-pool-identity:cross-tab', JSON.stringify(other));
    events.dispatchEvent(Object.assign(new Event('storage'), { key: 'unrelated', storageArea: storage }));
    events.dispatchEvent(Object.assign(new Event('storage'), { key: 'agents-pool-identity:cross-tab', storageArea: {} }));
    expect(notify).not.toHaveBeenCalled();
    expect(parseAppearance(readAppearance('cross-tab'), 'codex')).toEqual(chosen);
    events.dispatchEvent(Object.assign(new Event('storage'), { key: 'agents-pool-identity:cross-tab', storageArea: storage }));
    expect(notify).toHaveBeenCalledOnce();
    expect(parseAppearance(readAppearance('cross-tab'), 'codex')).toEqual(other);
    unsubscribe();
  });
});
