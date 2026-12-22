// Product renders keep both halves of the example visible without WebGL.
export default function ModelDevices({ progress }: { progress: number }) {
  if (progress < .3 || progress >= .82) {
    return <img className="journey-still" alt="" src="/assets/landing/engine-devices/phone.webp"/>;
  }
  return <div className="journey-pair">
    <figure><img alt="" src="/assets/landing/engine-devices/laptop.webp"/><figcaption>Laptop · First half</figcaption></figure>
    <figure><img alt="" src="/assets/landing/engine-devices/desktop.webp"/><figcaption>Desktop · Second half</figcaption></figure>
  </div>;
}
