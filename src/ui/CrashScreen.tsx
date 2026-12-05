import { Component, type ReactNode } from "react";
import { TopStrip } from "./WindowControls";

type State = { error: Error | null };

/** If anything below crashes, shows the error instead of leaving a blank, frozen window. */
export class CrashScreen extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <TopStrip />
        <h1 className="text-lg font-semibold">Something went wrong</h1>
        <p role="alert" className="max-w-md font-mono text-sm text-red-600">
          {this.state.error.message}
        </p>
        <button
          onClick={() => location.reload()}
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm text-white hover:bg-neutral-700"
        >
          Reload
        </button>
      </main>
    );
  }
}
