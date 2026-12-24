import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { setBaseUrl, setDefaultHeaders } from '@workspace/api-client-react'

const API_BASE_URL = import.meta.env.VITE_API_URL || ''
if (API_BASE_URL) setBaseUrl(API_BASE_URL)

// Boot script to initialize auth headers if a token exists
const boot = () => {
  const token = localStorage.getItem('portal_token')

  if (token) {
    setDefaultHeaders({
      'x-portal-token': token
    })
  } else {
    setDefaultHeaders({})
  }
}

boot()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
