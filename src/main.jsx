import './utils/installNewUserPreview' // first: swaps storage on /new-user before anything reads it
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './contexts/AuthContext'
import { UpdatePrompt } from './components/UpdatePrompt'
import { NewUserPreviewBar } from './components/NewUserPreviewBar'
import { startClickTracking } from './utils/trackClicks'

startClickTracking()

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AuthProvider>
      <App />
      <UpdatePrompt />
      <NewUserPreviewBar />
    </AuthProvider>
  </StrictMode>,
)
