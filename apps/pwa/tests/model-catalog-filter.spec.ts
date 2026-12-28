import { describe, expect, it } from 'vitest'
import {
  MODEL_PREFIX_ALL,
  clampModelPage,
  filterModelCatalog,
  modelPrefixOf,
  modelPrefixOptions,
  normalizeModelQuery,
  selectFilteredModelIds,
  unselectFilteredModelIds,
} from '../src/model-catalog-filter.js'

const models = [
  { id: 'anthropic/claude-sonnet-4', name: 'Claude Sonnet 4' },
  { id: 'MiniMax/minimax-m4', name: 'MiniMax M4' },
  { id: 'gpt-4o', name: 'GPT-4o' },
  { id: 'qwen3-max', name: 'Qwen3 Max' },
  { id: 'qwen3-coder', name: 'QWEN3 Coder' },
  { id: 'custom-model' },
]

describe('Model Access catalog filter helpers', () => {
  it('normalizes queries and extracts stable prefix labels', () => {
    expect(normalizeModelQuery('  ＡＮＴＨＲＯＰＩＣ   sonnet  ')).toEqual(['anthropic', 'sonnet'])
    expect(modelPrefixOf('anthropic/claude-sonnet-4')).toBe('anthropic')
    expect(modelPrefixOf('MiniMax/minimax-m4')).toBe('minimax')
    expect(modelPrefixOf('gpt-4o')).toBe('gpt')
    expect(modelPrefixOf('qwen3-max')).toBe('qwen3')
    expect(modelPrefixOf('custom_model')).toBe('custom')
    expect(modelPrefixOf('   ')).toBe('other')
    expect(modelPrefixOptions(models)).toEqual([
      { prefix: 'qwen3', count: 2 },
      { prefix: 'anthropic', count: 1 },
      { prefix: 'custom', count: 1 },
      { prefix: 'gpt', count: 1 },
      { prefix: 'minimax', count: 1 },
    ])
  })

  it('filters by AND tokens, selection state and prefix', () => {
    expect(filterModelCatalog(models, { query: 'qwen3', selection: 'all', prefix: MODEL_PREFIX_ALL }, []))
      .toHaveLength(2)
    expect(filterModelCatalog(models, { query: 'claude sonnet', selection: 'all', prefix: MODEL_PREFIX_ALL }, []).map(model => model.id))
      .toEqual(['anthropic/claude-sonnet-4'])
    expect(filterModelCatalog(models, { query: '', selection: 'selected', prefix: MODEL_PREFIX_ALL }, ['gpt-4o', 'qwen3-max']).map(model => model.id))
      .toEqual(['gpt-4o', 'qwen3-max'])
    expect(filterModelCatalog(models, { query: '', selection: 'unselected', prefix: 'qwen3' }, ['qwen3-max']).map(model => model.id))
      .toEqual(['qwen3-coder'])
    expect(filterModelCatalog(models, { query: '', selection: 'all', prefix: 'anthropic' }, []).map(model => model.id))
      .toEqual(['anthropic/claude-sonnet-4'])
  })

  it('treats an empty allowlist as no allowlist while filtering selected/unselected', () => {
    const selected = filterModelCatalog(models, { query: '', selection: 'selected', prefix: MODEL_PREFIX_ALL }, [])
    expect(selected).toEqual([])
    const unselected = filterModelCatalog(models, { query: '', selection: 'unselected', prefix: MODEL_PREFIX_ALL }, [])
    expect(unselected).toHaveLength(models.length)
  })

  it('bulk-selects and bulk-unselects only the visible filtered subset', () => {
    const filtered = models.filter(model => model.id.startsWith('qwen3'))
    const allowed = ['gpt-4o', 'qwen3-max']
    expect(selectFilteredModelIds(allowed, filtered)).toEqual(['gpt-4o', 'qwen3-max', 'qwen3-coder'])
    expect(selectFilteredModelIds(['gpt-4o'], filtered)).toEqual(['gpt-4o', 'qwen3-max', 'qwen3-coder'])
    expect(unselectFilteredModelIds(allowed, filtered)).toEqual(['gpt-4o'])
  })

  it('clamps page numbers safely', () => {
    expect(clampModelPage(0, 3)).toBe(1)
    expect(clampModelPage(9, 3)).toBe(3)
    expect(clampModelPage(2, 0)).toBe(1)
    expect(clampModelPage(Number.NaN, 3)).toBe(1)
  })
})
