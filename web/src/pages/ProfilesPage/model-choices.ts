import { useCallback, useRef, useState } from "react";
import { api } from "@/lib/api";

type ModelChoice = { provider: string; model: string; label: string };

async function fetchModelChoices(profile?: string) {
  const res = await api.getModelOptions(profile);
  const flat: ModelChoice[] = [];
  for (const prov of res.providers ?? []) {
    for (const m of prov.models ?? []) {
      flat.push({
        provider: prov.slug,
        model: m,
        label: `${prov.name} · ${m}`,
      });
    }
  }
  return flat;
}

/** The create dialog's catalog: the management profile's, loaded on first use. */
export function useCreateModelChoices() {
  const [modelChoices, setModelChoices] = useState<ModelChoice[] | null>(null);
  const modelChoicesLoading = useRef(false);

  const loadModelChoices = useCallback(() => {
    if (modelChoices !== null || modelChoicesLoading.current) return;
    modelChoicesLoading.current = true;
    fetchModelChoices()
      .then(setModelChoices)
      .catch(() => setModelChoices([]))
      .finally(() => {
        modelChoicesLoading.current = false;
      });
  }, [modelChoices]);

  return { modelChoices, loadModelChoices };
}

/** The model editor lists the edited profile's own catalog, not the create dialog's. */
export function useEditModelChoices() {
  const [editModelChoices, setEditModelChoices] = useState<
    ModelChoice[] | null
  >(null);
  const activeModelRequest = useRef<string | null>(null);

  const loadEdit = useCallback((profile: string) => {
    setEditModelChoices(null);
    activeModelRequest.current = profile;
    fetchModelChoices(profile)
      .catch(() => [])
      .then((choices) => {
        // A slow reply for a previously opened profile must not land here.
        if (activeModelRequest.current === profile) {
          setEditModelChoices(choices);
        }
      });
  }, []);

  const dropEdit = useCallback(() => {
    activeModelRequest.current = null;
  }, []);

  return { editModelChoices, loadEdit, dropEdit };
}
