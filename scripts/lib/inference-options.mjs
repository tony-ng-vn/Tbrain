// After a short query, idle ONNX threads can compete with the next model
// for CPU. Give q8 pools a short wait for adjacent operations, then sleep.
// The Node binding expects string values for session configuration entries.
export function inferenceOptions(dtype, intraOpNumThreads) {
  const options = { intraOpNumThreads, interOpNumThreads: 1 };
  if (dtype === "q8" && intraOpNumThreads > 1) {
    options.extra = { session: { intra_op: { spin_duration_us: "100" } } };
  }
  return options;
}
