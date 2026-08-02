import axios from 'axios'

// Remove credentials persisted by pre-cookie builds. Authentication now uses HttpOnly cookies only.
if (typeof window !== 'undefined') {
  window.localStorage.removeItem('xddq_clone_token')
}

export const api = axios.create({
  baseURL: '/api',
  timeout: 20000,
  withCredentials: true,
})
