/** Shimmer placeholder shown only while the device inventory first loads. */
export function SkeletonRows({ count = 8 }: { count?: number }) {
  return (
    <div
      className="skeleton-table"
      data-testid="inventory-loading"
      aria-busy="true"
      aria-label="Loading devices"
    >
      <div className="skeleton-row skeleton-header">
        <span className="skeleton-block skeleton-lg" />
        <span className="skeleton-block skeleton-md" />
        <span className="skeleton-block skeleton-sm" />
        <span className="skeleton-block skeleton-md" />
      </div>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skeleton-row">
          <span className="skeleton-block skeleton-lg" />
          <span className="skeleton-block skeleton-md" />
          <span className="skeleton-block skeleton-sm" />
          <span className="skeleton-block skeleton-md" />
        </div>
      ))}
    </div>
  )
}
