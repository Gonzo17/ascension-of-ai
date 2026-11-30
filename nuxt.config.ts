// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  modules: [
    '@nuxt/eslint',
    '@nuxt/ui',
    '@nuxtjs/i18n',
    '@nuxtjs/supabase',
    '@pinia/nuxt'
  ],

  devtools: {
    enabled: true
  },

  css: ['~/assets/css/main.css'],

  routeRules: {
    '/': { prerender: true },
    '/prototype-map': { ssr: false } // PROTOTYPE
  },

  compatibilityDate: '2025-01-15',

  // PROTOTYPE: pre-bundle three so the first load does not trigger a reload loop
  vite: {
    optimizeDeps: {
      include: ['three', ...['postprocessing/EffectComposer', 'postprocessing/RenderPass', 'postprocessing/UnrealBloomPass', 'postprocessing/OutputPass', 'environments/RoomEnvironment', 'lines/LineSegments2', 'lines/LineSegmentsGeometry', 'lines/LineMaterial', 'utils/BufferGeometryUtils'].map(m => `three/examples/jsm/${m}.js`)]
    }
  },

  eslint: {
    config: {
      stylistic: {
        commaDangle: 'never',
        braceStyle: '1tbs'
      }
    }
  },

  i18n: {
    locales: [
      { code: 'en', files: ['en.json', 'events.en.json'], name: 'English' },
      { code: 'de', files: ['de.json', 'events.de.json'], name: 'Deutsch' }
    ],
    defaultLocale: 'en',
    strategy: 'no_prefix'
  },

  supabase: {
    redirectOptions: {
      login: '/login',
      callback: '/confirm',
      exclude: ['/', '/login', '/confirm', '/prototype-map'] // PROTOTYPE: drop '/prototype-map'
    }
  }
})
