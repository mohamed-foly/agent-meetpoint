export function BrandArt({
  kind,
  name,
  className = 'guide-art',
}: {
  kind: 'guide' | 'empty-states';
  name: string;
  className?: string;
}) {
  return (
    <>
      <img className={`${className} theme-art-light`} src={`/brand/${kind}/${name}-light.svg`} alt="" loading="lazy" />
      <img className={`${className} theme-art-dark`} src={`/brand/${kind}/${name}-dark.svg`} alt="" loading="lazy" />
    </>
  );
}
