import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DialRoot, useDialKit } from "dialkit";
import "dialkit/styles.css";
import { PathCarouselEditor } from "@/editor/path-editor";
import "./style.css";

const names = ["fare", "dependencies", "metrics", "review", "spike", "chart", "retry", "agent", "diff", "rail", "seat"];
const images = names.map((n) => ASSETS[n]);
const labels = [
  "Fare feedback",
  "Workspace dependencies",
  "Retry metrics",
  "Code review",
  "Spike feedback",
  "Retry chart",
  "Retry architecture",
  "Agent note",
  "Retry diff",
  "Glacier Express",
  "Seat reservation",
];
const camera = { position: [0, 4.8, 17], target: [0, 0, 0], fov: 44 };
const knot = (anchor, handle) => ({
  anchor,
  incoming: anchor.map((v, i) => v - handle[i]),
  outgoing: anchor.map((v, i) => v + handle[i]),
});
const paths = {
  Arc: [knot([-17, 4, -1], [9, -2, 3]), knot([0, 2, 10], [5, 0, 0]), knot([17, 4, -1], [9, 2, -3])],
  Wave: [
    knot([-17, 1, -2], [6, 2, 3]),
    knot([-5, 3.2, 6], [3, 0, 2]),
    knot([3, 1.6, 9], [4, 0, -1]),
    knot([17, 4, -1], [6, 1, -5]),
  ],
  Orbit: [
    knot([0, 2, 10], [5, 0, 0]),
    knot([9, 3, 2], [0, 0, -4.42]),
    knot([0, 2, -6], [-5, 0, 0]),
    knot([-9, 3, 2], [0, 0, 4.42]),
  ],
};
const controls = {
  speed: [-0.42, -1.5, 1.5, 0.01],
  count: [40, 8, 64, 1],
  cardSize: [2.45, 1, 3.5, 0.05],
  rotation: [60, -90, 90, 1],
  roundness: [0.04, 0, 0.25, 0.01],
  alignToPath: true,
  glass: false,
};
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const icons = {
  Pause: "M8 5v14 M16 5v14",
  Play: "M6 4l13 8-13 8Z",
  Tune: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  Edit: "M3 17h4v4H3zM17 3h4v4h-4zM5 17C5 7 19 17 19 7M3 5h9M5 3v4M19 17v4M12 19h9",
  Copy: "M9 9h11v12H9zM15 6V3H4v12h2",
  Copied: "M4 12l5 5 11-11",
};
function Icon({ name }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "Pause" ? 3 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
function Gallery() {
  return (
    <div className="gallery" aria-label="Draugh Card gallery">
      {images.map((src, i) => (
        <img key={names[i]} src={src} alt={labels[i]} />
      ))}
    </div>
  );
}
class SceneBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <Gallery /> : this.props.children;
  }
}
const probe = document.createElement("canvas").getContext("webgl2");
const supported = !!probe;
probe?.getExtension("WEBGL_lose_context")?.loseContext();
function App() {
  const [preset, choose] = useState("Arc");
  const [editing, edit] = useState(false);
  const [tuning, tune] = useState(false);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState("");
  const [paused, pause] = useState(false);
  const [reduce, setReduce] = useState(reduced.matches);
  // Restore each preset on mount. Feeding edits back as props would reset the editor’s undo history.
  const custom = useRef({});
  const initial = React.useMemo(
    () => custom.current[preset] ?? { path: paths[preset], loop: preset === "Orbit" },
    [preset],
  );
  const dial = useDialKit("Marquee", controls);
  const options = {
    ...dial,
    autoplay: !paused && !reduce,
    intro: false,
    drag: true,
    wheel: false,
    depth: 0.018,
    glass: dial.glass ? { blur: 2, edge: 0.08, fade: 0.2, sheen: 0.06 } : false,
    hover: { speed: 0.2, lift: 0.26, duration: 0.2 },
    fog: false,
  };
  useEffect(() => {
    const change = () => setReduce(reduced.matches);
    reduced.addEventListener("change", change);
    return () => reduced.removeEventListener("change", change);
  }, []);
  const copy = async () => {
    const geometry = custom.current[preset] ?? initial;
    const scene = { ...geometry, camera, options, images: names.map((n) => "cards/" + n + ".webp") };
    const text = [
      `Recreate the ${preset} marquee from the Draugh experiment using Daniel Petho’s PathCarousel.`,
      "https://3d-path-marquee.danielpetho.com/r/path-marquee.json",
      "Resolve the image paths relative to examples/marquee. Use sRGB textures.",
      "Pass path, loop, images and camera as props and spread options.",
      "Keep pause, drag and reduced-motion support. Use a scrollable image strip without WebGL.",
      "Keep the editor and DialKit out of production.",
      "",
      JSON.stringify(scene, null, 2),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      tune(false);
      setManual(text);
    }
  };
  const action = paused ? "Play" : "Pause";
  return (
    <main>
      <header>
        <h1>
          Draugh
          <svg aria-hidden="true" viewBox="0 0 193 18">
            <path
              d="M3 15 Q70 -2 188 7 Q121 6 71 15"
              fill="none"
              stroke="#f05242"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
        </h1>
        <p>
          {editing ? "Drag a point to reshape the path. Press D to return." : "Review your agent’s work on one canvas."}
        </p>
      </header>
      {supported && (
        <nav aria-label="Marquee paths">
          {Object.keys(paths).map((name) => (
            <button key={name} aria-pressed={name === preset} onClick={() => choose(name)}>
              {name}
            </button>
          ))}
        </nav>
      )}
      <section className="stage" aria-label="Draugh examples">
        {supported ? (
          <PathCarouselEditor
            key={preset}
            {...initial}
            camera={camera}
            images={images}
            {...options}
            editing={editing}
            setEditing={edit}
            storageKey={false}
            onPathChange={(path, loop) => {
              custom.current[preset] = { path, loop };
            }}
          />
        ) : (
          <Gallery />
        )}
      </section>
      {supported && (
        <footer>
          {!reduce && !editing && (
            <button aria-label={action} title={action} onClick={() => pause(!paused)}>
              <Icon name={action} />
            </button>
          )}
          <button
            aria-pressed={editing}
            onClick={() => {
              tune(false);
              edit(!editing);
            }}
          >
            <Icon name="Edit" />
            {editing ? "Preview" : "Edit path"}
          </button>
          <button aria-expanded={tuning} onClick={() => tune(!tuning)}>
            <Icon name="Tune" />
            Tune
          </button>
          <button className="copy" onClick={copy}>
            <Icon name={copied ? "Copied" : "Copy"} />
            {copied ? "Copied" : "Copy for agent"}
          </button>
        </footer>
      )}
      {tuning && (
        <aside className="tuner">
          <DialRoot mode="inline" productionEnabled defaultOpen />
        </aside>
      )}
      {manual && (
        <div className="manual">
          <label>
            Copy the selected prompt
            <textarea readOnly value={manual} autoFocus onFocus={(event) => event.target.select()} />
          </label>
          <button onClick={() => setManual("")}>Done</button>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")).render(
  <SceneBoundary>
    <App />
  </SceneBoundary>,
);
