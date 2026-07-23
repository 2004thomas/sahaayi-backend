import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(async () => {
  // Dynamically import the named export to bypass the module resolution loop
  const { VitePWA } = await import('vite-plugin-pwa')

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        manifest: {
          name: 'Sahaayi AI',
          short_name: 'Sahaayi',
          theme_color: '#ffffff',
          display: 'standalone',
          icons: [
            { src: 'icon-192x192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icon-512x512.png', sizes: '512x512', type: 'image/png' }
          ]
        }
      })
    ]
  }
})