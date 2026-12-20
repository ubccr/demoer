import { createRef } from "react";
import type { WorkspaceImperativeHandle } from "react-resizable-panels";
import type { View } from "./layout";

export const dock = createRef<WorkspaceImperativeHandle<View>>();
