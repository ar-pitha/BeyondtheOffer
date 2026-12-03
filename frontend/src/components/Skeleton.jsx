// The site's one loading look: grey shapes in the size of what's coming, with the same shimmer.
// Each matches its real layout, so nothing jumps when the data arrives.

const range = (n) => Array.from({ length: n }, (_, i) => i);

function Busy({ label }) {
  return <span className="sr-only" role="status">{label}</span>;
}

// Same footprint as OppRow
export function SkeletonRows({ count = 6, label = "Loading openings…" }) {
  return (
    <>
      <Busy label={label} />
      <ul className="rows" aria-hidden="true">
        {range(count).map((i) => (
          <li key={i} className="row skeleton-row">
            <div className="row-body">
              <span className="skeleton skeleton-title" />
              <span className="skeleton skeleton-org" />
              <span className="skeleton skeleton-meta" />
              <span className="skeleton skeleton-action" />
            </div>
            <span className="skeleton skeleton-stub" />
          </li>
        ))}
      </ul>
    </>
  );
}

// Same footprint as a news story
export function SkeletonStories({ count = 5 }) {
  return (
    <>
      <Busy label="Loading news…" />
      <ul className="stories" aria-hidden="true">
        {range(count).map((i) => (
          <li key={i} className="story skeleton-row">
            <span className="skeleton skeleton-meta" style={{ width: "40%" }} />
            <span className="skeleton skeleton-title" style={{ marginTop: 10, width: "92%" }} />
            <span className="skeleton skeleton-title" style={{ marginTop: 6, width: "64%" }} />
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line" style={{ width: "80%" }} />
          </li>
        ))}
      </ul>
    </>
  );
}

// An admin page: title, optional stat cards or tabs, then a list
export function SkeletonAdmin({ stats = 0, tabs = 0, rows = 6 }) {
  return (
    <div className="page container">
      <Busy label="Loading…" />
      <div aria-hidden="true">
        <div className="admin-header">
          <span className="skeleton skeleton-heading" />
          <span className="skeleton skeleton-button" />
        </div>
        {stats > 0 && (
          <div className="stats-grid">
            {range(stats).map((i) => (
              <div key={i} className="stat-card">
                <span className="skeleton skeleton-number" />
                <span className="skeleton skeleton-org" style={{ width: "60%" }} />
              </div>
            ))}
          </div>
        )}
        {tabs > 0 && (
          <div className="skeleton-tabs">
            {range(tabs).map((i) => <span key={i} className="skeleton skeleton-tab" />)}
          </div>
        )}
        <div className="skeleton-list">
          {range(rows).map((i) => (
            <div key={i} className="skeleton-list-row">
              <span className="skeleton skeleton-thumb" />
              <div className="row-body">
                <span className="skeleton skeleton-title" />
                <span className="skeleton skeleton-meta" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
