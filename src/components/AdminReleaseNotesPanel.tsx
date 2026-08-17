import { CURRENT_APP_VERSION, RELEASE_NOTES } from '../releaseNotes'

export function AdminReleaseNotesPanel() {
  return (
    <section className="section admin-release-notes" aria-labelledby="admin-release-notes-title">
      <div className="toolbar">
        <div>
          <h2 id="admin-release-notes-title">更新日志</h2>
          <p className="hint">当前版本 {CURRENT_APP_VERSION}</p>
        </div>
      </div>
      <ol className="admin-release-notes-list">
        {RELEASE_NOTES.map((release) => (
          <li key={release.version}>
            <header>
              <strong>v{release.version}</strong>
              <time dateTime={release.date}>{release.date}</time>
            </header>
            <ul>
              {release.changes.map((change) => <li key={change}>{change}</li>)}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  )
}
