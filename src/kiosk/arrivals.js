// Ảnh đang về từ máy ảnh, theo thứ tự chụp: { token, key, quick, id, image, mirrored }.
// quick: ảnh xem nhanh nhúng trong tệp (hiện trước, đã lật đúng chiều). image: ảnh nét hiện thay — bản 1600 px đã lật,
// hoặc ảnh gốc chưa lật (mirrored) khi máy ảnh không có ảnh xem nhanh. id: mã ảnh, có cùng lúc với ảnh nét. Ảnh chỉ tính
// là đã chụp sau khi lưu vào máy; danh sách này chỉ để hiện.

// Đợi khung hình có ảnh vừa thêm được vẽ (tab ẩn không có khung hình: tối đa 0,12 giây).
export const painted = () => new Promise((resolve) => {
  const timer = setTimeout(resolve, 120);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    clearTimeout(timer);
    resolve();
  }));
});

export const addQuick = (list, photo) => (list.some((a) => a.key === photo.key) ? list : [...list, photo]);

// Ảnh nét của tấm đã hiện tạm, hoặc tấm chưa hiện gì.
export function addSharp(list, photo) {
  const at = list.findIndex((a) => a.key === photo.key || a.id === photo.id);
  return at < 0 ? [...list, photo] : list.map((a, i) => (i === at ? { ...a, ...photo, key: a.key } : a));
}

export const dropArrival = (list, id) => (list.some((a) => a.id === id) ? list.filter((a) => a.id !== id) : list);

// Bỏ các tấm đã lưu (màn dùng ảnh xem trước của chúng), trừ tấm mới nhất: giữ nguyên ảnh đang hiện cho tới khi có tấm
// mới hơn. unsaved = false: không còn tệp nào đang về, bỏ cả tấm hiện tạm mà tệp không bao giờ về đủ.
export function settleArrivals(list, savedIds, unsaved = true) {
  const next = list.filter((a, i) => (a.id && savedIds.has(a.id) ? i === list.length - 1 : unsaved));
  return next.length === list.length ? list : next;
}

// Ảnh cho màn chụp. shots: mọi tấm theo thứ tự (cột ảnh nhỏ: ảnh xem nhanh rồi ảnh xem trước, không giải mã ảnh gốc ở
// đây nếu không cần). latest: tấm mới nhất ở ô lớn. waiting: số tấm đã hiện nhưng chưa lưu xong.
export function shotsOnScreen(saved, arrivals) {
  const keys = new Set(saved.map((shot) => shot.key));
  const waiting = arrivals.filter((a) => !a.id || !keys.has(a.id));
  const shots = [...saved, ...waiting.map((a) => ({
    key: a.id || a.key, preview: a.quick || a.image, flip: Boolean(!a.quick && a.mirrored),
  }))];
  const newest = waiting.at(-1) || arrivals.findLast((a) => a.id === saved.at(-1)?.key);
  const latest = !newest ? shots.at(-1)
    : { ...shots.at(-1), preview: newest.image || newest.quick, flip: Boolean(newest.image && newest.mirrored) };
  return { shots, latest, waiting: waiting.length, rough: Boolean(waiting.length && !newest.image) };
}
