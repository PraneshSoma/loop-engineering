import * as YAML from 'yaml'

test('a list can be a key after a blank line', () => {
  const doc = YAML.parseDocument<YAML.YAMLMap, false>('1: 2\n\n[3]: 4')
  expect(doc.errors).toEqual([])
  expect(doc.value).toMatchObject({ size: 2 })
})
