import * as YAML from 'yaml'

test('a character code that is too high is reported, not thrown', () => {
  const doc = YAML.parseDocument('"\\U00110000"')
  expect(doc.errors.map(error => error.code)).toEqual(['BAD_DQ_ESCAPE'])
})
