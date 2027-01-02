import * as YAML from 'yaml'

test('a number that is too big is written back as it was', () => {
  expect(String(YAML.parseDocument('gitsha: 61e9540'))).toBe('gitsha: 61e9540\n')
})
