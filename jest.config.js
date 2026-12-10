/* eslint-disable @typescript-eslint/no-require-imports */
const nextJest = require('next/jest');

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files in your test environment
  dir: './',
});

// Add any custom config to be passed to Jest
const customJestConfig = {
  setupFiles: ['<rootDir>/jest.env.js'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testEnvironment: 'jest-environment-jsdom',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
    // `next/cache` transitively loads next/src/server/web/spec-extension
    // which uses `class extends Request` from the web fetch APIs. jsdom
    // supports these globals, but the chain pulls in node-fetch ESM
    // modules the test environment can't resolve cleanly. Stubbing
    // `next/cache` here is the standard next/jest workaround — production
    // behavior is untouched because Next.js wires the real
    // `unstable_cache` / `revalidateTag` for Server Components and Server
    // Actions at runtime.
    '^next/cache$': '<rootDir>/tests/__mocks__/next-cache.ts',
    // undici (the server's Appwrite connection pool) needs web globals jsdom lacks
    // (ReadableStream, MessagePort, ...). Tests never open real connections.
    '^undici$': '<rootDir>/tests/__mocks__/undici.ts',
    // web-push 4 and its dependencies are ES modules; tests never send real pushes.
    '^web-push$': '<rootDir>/tests/__mocks__/web-push.ts',
  },
  testMatch: [
    '<rootDir>/tests/**/*.test.ts',
    '<rootDir>/tests/**/*.test.tsx',
  ],
  collectCoverageFrom: [
    'lib/**/*.{js,jsx,ts,tsx}',
    'app/**/*.{js,jsx,ts,tsx}',
    '!**/*.d.ts',
    '!**/node_modules/**',
    '!**/.next/**',
  ],
};

// createJestConfig is exported this way to ensure that next/jest can load the Next.js config which is async
// TanStack Table v9 and its store ship only as ES modules. next/jest ignores all of
// node_modules for transforms, so let these packages through (Next.js itself
// bundles them normally for the app).
const esmPackages = ['@tanstack/react-table', '@tanstack/table-core', '@tanstack/react-store', '@tanstack/store'];
module.exports = async () => {
  const config = await createJestConfig(customJestConfig)();
  config.transformIgnorePatterns = [
    `/node_modules/(?!(${esmPackages.map(name => name.replace('/', '\/')).join('|')})/)`,
    ...config.transformIgnorePatterns.filter(pattern => !pattern.startsWith('/node_modules/')),
  ];
  return config;
};

