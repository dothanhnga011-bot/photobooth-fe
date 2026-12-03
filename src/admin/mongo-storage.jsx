import { AlertTriangle, Database, HardDrive, Info } from "lucide-react";
import { useStorageMonitor } from "./storage-monitor";
import {
  knownSize,
  storageMB,
  storageNumber,
  StorageCapacity,
  StorageMetric,
} from "./storage-ui";

export function mongoStorageState(summary) {
  const cluster = summary?.cluster;
  const quota = summary?.quota;
  const measured = cluster?.available && knownSize(cluster.usedBytes);
  const knownQuota =
    measured &&
    quota?.scope === "cluster" &&
    knownSize(quota.remainingBytes) &&
    knownSize(quota.usagePercent) &&
    Number.isFinite(quota.limitMB) &&
    quota.limitMB > 0;
  const level = !knownQuota
    ? "unknown"
    : quota.usagePercent >= 90
      ? "critical"
      : quota.usagePercent >= 80
        ? "warning"
        : "normal";
  return { measured, knownQuota, level };
}

export function MongoStorage() {
  const { summary } = useStorageMonitor();
  const quota = summary.quota;
  const database = summary.database;
  const cluster = summary.cluster;
  const { measured, knownQuota, level } = mongoStorageState(summary);
  const warning = ["critical", "warning"].includes(level);
  return (
    <section
      className="panel storage-mongo"
      aria-labelledby="mongo-storage-title"
    >
      <header className="storage-store-heading">
        <h4 id="mongo-storage-title">
          <Database size={18} aria-hidden="true" /> Dữ liệu MongoDB Atlas
        </h4>
        <span className={`storage-state is-${level}`}>
          {knownQuota
            ? `${storageNumber.format(quota.usagePercent)}% đã dùng`
            : measured && quota.limitMB == null
              ? "Chưa đặt mức theo dõi"
              : "Chưa đủ số liệu"}
        </span>
      </header>
      <div className="storage-metrics">
        <StorageMetric
          icon={Database}
          title={
            measured
              ? "Dung lượng MongoDB Atlas"
              : "Dung lượng database ứng dụng"
          }
          value={
            measured
              ? storageMB(cluster.usedBytes)
              : database.available
                ? storageMB(database.usedBytes)
                : "Chưa đo được"
          }
        >
          {measured
            ? "Dữ liệu và chỉ mục toàn cluster"
            : "Chỉ tính database của ứng dụng"}
        </StorageMetric>
        <StorageMetric
          icon={HardDrive}
          title="MongoDB Atlas còn lại"
          value={
            knownQuota
              ? storageMB(quota.remainingBytes)
              : quota.limitMB == null
                ? "Chưa biết giới hạn"
                : "Chưa đo được MongoDB"
          }
          className={`storage-remaining storage-level-${level}`}
        >
          {quota.limitMB == null
            ? "Chưa đặt mức theo dõi"
            : `Mức theo dõi: ${storageNumber.format(quota.limitMB)} MB`}
        </StorageMetric>
      </div>
      {knownQuota && (
        <StorageCapacity
          level={level}
          label="Dung lượng MongoDB đã dùng"
          percent={quota.usagePercent}
          ariaLabel="Phần trăm dung lượng đã dùng"
        />
      )}
      {(warning || !knownQuota) && (
        <div
          className={`storage-note storage-note-${level}`}
          role={warning ? "alert" : "note"}
        >
          {warning ? (
            <AlertTriangle size={18} aria-hidden="true" />
          ) : (
            <Info size={18} aria-hidden="true" />
          )}
          <div>
            <strong>
              {warning
                ? "MongoDB gần chạm mức theo dõi"
                : quota.limitMB == null
                  ? "Chưa đặt mức theo dõi MongoDB"
                  : "Chưa đo được dung lượng toàn cluster"}
            </strong>
          </div>
        </div>
      )}
      {!measured && cluster?.error && <p className="storage-source is-unavailable">{cluster.error}</p>}
    </section>
  );
}
