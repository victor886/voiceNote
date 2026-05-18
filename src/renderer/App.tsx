import { useEffect, useState } from 'react'
import { Settings } from './components/Settings'
import { Notepad } from './components/Notepad'
import { VoiceOverlay } from './components/VoiceOverlay'

function App() {
  const [route, setRoute] = useState(window.location.hash || '#/')

  useEffect(() => {
    const onHashChange = () => setRoute(window.location.hash || '#/')
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  if (route === '#/voice' || route === '#voice') return <VoiceOverlay />
  if (route === '#/settings' || route === '#settings') return <Settings />
  return <Notepad />
}

export default App
