export type Team = { name: string; short: string; players: string[] };

// In batting order. The last five also bowl. The players are real, the matches are simulated.
export const TEAM_A: Team = {
  name: 'India XI',
  short: 'IND',
  players: [
    'Rohit Sharma', 'Shubman Gill', 'Virat Kohli', 'Ishan Kishan', 'K L Rahul', 'Hardik Pandya',
    'Ravindra Jadeja', 'Axar Patel', 'Arshdeep Singh', 'Jasprit Bumrah', 'Mohammed Siraj',
  ],
};

export const TEAM_B: Team = {
  name: 'World XI',
  short: 'WRL',
  players: [
    'Travis Head', 'Quinton de Kock', 'Joe Root', 'Shai Hope', 'Daryl Mitchell',
    'Mitchell Santner', 'Marco Jansen', 'Pat Cummins', 'Rashid Khan', 'Mitchell Starc', 'Kagiso Rabada',
  ],
};
