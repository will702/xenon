/** The forge (GitHub or GitLab) refused, with a 4xx answer. Nothing was made; asking again may work. */
export class Refused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Refused";
  }
}
