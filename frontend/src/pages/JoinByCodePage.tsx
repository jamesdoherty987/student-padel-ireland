import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import BackButton from '../components/BackButton'
import NavBar from '../components/NavBar'
import { HaveCodeButton } from '../components/JoinCodeModal'
import { cleanInviteCode, resolveInviteCode } from '../utils/inviteCode'
import { useAuth } from '../context/AuthContext'
import { usePageSeo } from '../hooks/usePageSeo'
import { apiErrorMessage } from '../services/api'
import './Tournament.css'
import './Community.css'

/**
 * Deep link / QR target for invite codes.
 * Bare /join redirects to tournaments with the join popup open - there is no Join code tab.
 */
export default function JoinByCodePage() {
  const { code = '' } = useParams()
  const { user, loading } = useAuth()
  const navigate = useNavigate()
  const [autoError, setAutoError] = useState('')
  const [autoStatus, setAutoStatus] = useState('')
  const clean = cleanInviteCode(code)
  const hasCodeParam = Boolean(code)

  usePageSeo({
    title: 'Join with a code',
    description:
      'Join a Student Padel Ireland tournament with an invite code from a friend or the event admin.',
    path: clean ? `/join/${clean}` : '/join',
  })

  useEffect(() => {
    if (!hasCodeParam || loading || !clean || clean.length < 6) return
    let cancelled = false
    setAutoError('')
    setAutoStatus('Looking up invite…')
    ;(async () => {
      try {
        const invite = await resolveInviteCode(clean)
        if (cancelled) return
        setAutoStatus(`Opening ${invite.name}…`)
        if (invite.kind === 'tournament') {
          if (user) navigate(invite.join_path, { replace: true })
          else navigate(`/login?next=${encodeURIComponent(invite.join_path)}`, { replace: true })
        } else {
          navigate(invite.join_path, { replace: true })
        }
      } catch (e) {
        if (!cancelled) {
          setAutoStatus('')
          setAutoError(apiErrorMessage(e, 'Invite code not found'))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [hasCodeParam, loading, clean, user, navigate])

  if (!hasCodeParam) {
    return <Navigate to="/tournaments?join=1" replace />
  }

  return (
    <div className="app-shell">
      <NavBar />
      <main className="page join-any-page">
        <BackButton fallbackTo="/tournaments" />
        <h1 className="page-title">
          {autoError ? 'Code not found' : clean.length < 6 ? 'Incomplete code' : 'Joining…'}
        </h1>
        <p className="page-sub">Code {clean || '-'}</p>

        {clean.length >= 6 && !autoError && autoStatus && <p className="muted-note">{autoStatus}</p>}
        {autoError && (
          <div className="empty-state" style={{ padding: '1.25rem 0' }}>
            <p>{autoError}</p>
            <div className="header-actions">
              <HaveCodeButton className="btn btn-primary" initialCode={clean}>
                Try another code
              </HaveCodeButton>
              <Link to="/tournaments" className="btn btn-ghost">
                Browse tournaments
              </Link>
            </div>
          </div>
        )}
        {clean.length < 6 && (
          <div className="empty-state" style={{ padding: '1.25rem 0' }}>
            <p>That invite code looks incomplete. Codes are usually 8 characters.</p>
            <div className="header-actions">
              <HaveCodeButton className="btn btn-primary">Enter a code</HaveCodeButton>
              <Link to="/tournaments" className="btn btn-ghost">
                Browse tournaments
              </Link>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
