/** No exploration with that id (or it is being deleted). Maps to 404. */
export class ExplorationNotFoundError extends Error {
  constructor(readonly id: string) {
    super(`Exploration ${id} not found`);
    this.name = "ExplorationNotFoundError";
  }
}
