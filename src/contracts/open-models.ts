export interface OpenModel {
  id: string;
  category: "language" | "image" | "video";
  createdAt: string;
  license: "apache-2.0" | "mit";
}

export interface OpenModels {
  updatedAt: string | null;
  models: OpenModel[];
}

export const modelSource = /^[\w-][\w.-]*\/[\w-][\w.-]*$/;
