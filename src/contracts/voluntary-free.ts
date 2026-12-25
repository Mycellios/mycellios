// A separate serving identity prevents a discounted request reaching a paid
// replica of the same weights. The signed deployment carries the owner's opt-in.
export const voluntaryPrefix = "mycellios-free-";
export const voluntaryModel = /^mycellios-free-[a-z0-9][a-z0-9._-]{0,111}$/;

export function validVoluntaryReplica(model: string, optedIn: boolean | undefined, replica: boolean): boolean {
  if (!model.startsWith(voluntaryPrefix)) return !optedIn;
  return optedIn === true && replica && voluntaryModel.test(model);
}
