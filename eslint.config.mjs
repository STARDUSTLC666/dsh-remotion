// TypeScript is checked by strict tsc; this gate covers executable JS sources.
export default [{
  ignores: ['lib/**', 'node_modules/**', '.audit/**', '.superpowers/**', 'skills/**', 'reports/**'],
}, {
  files: ['scripts/**/*.mjs', 'templates/**/*.js', 'test/**/*.mjs', '*.mjs', '.github/scripts/**/*.mjs'],
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  rules: {
    'constructor-super': 'error', 'no-dupe-args': 'error', 'no-dupe-class-members': 'error',
    'no-dupe-else-if': 'error', 'no-dupe-keys': 'error', 'no-duplicate-case': 'error',
    'no-empty-character-class': 'error', 'no-ex-assign': 'error', 'no-func-assign': 'error',
    'no-invalid-regexp': 'error', 'no-loss-of-precision': 'error', 'no-setter-return': 'error',
    'no-unexpected-multiline': 'error', 'no-unreachable': 'error', 'no-unsafe-finally': 'error',
    'use-isnan': 'error', 'valid-typeof': 'error',
  },
}]
