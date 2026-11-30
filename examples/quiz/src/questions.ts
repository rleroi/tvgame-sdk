/** Server-only: this file holds the answers. It must never be imported by host.tsx or controller.tsx. */
export interface Question {
  text: string
  choices: readonly [string, string, string, string]
  /** Index into `choices`. */
  correct: 0 | 1 | 2 | 3
}

export const QUESTIONS: readonly Question[] = [
  { text: 'What is the chemical symbol for gold?', choices: ['Ag', 'Au', 'Gd', 'Go'], correct: 1 },
  { text: 'How many strings does a standard violin have?', choices: ['Four', 'Five', 'Six', 'Seven'], correct: 0 },
  { text: 'Which ocean is the largest?', choices: ['Atlantic', 'Indian', 'Arctic', 'Pacific'], correct: 3 },
  { text: 'What is the capital of Australia?', choices: ['Sydney', 'Melbourne', 'Canberra', 'Perth'], correct: 2 },
  { text: 'Which planet is closest to the Sun?', choices: ['Venus', 'Mercury', 'Mars', 'Earth'], correct: 1 },
  { text: 'In which year did people first walk on the Moon?', choices: ['1959', '1965', '1969', '1972'], correct: 2 },
  { text: 'What is the smallest prime number?', choices: ['Zero', 'One', 'Two', 'Three'], correct: 2 },
  { text: 'How many sides does a hexagon have?', choices: ['Five', 'Six', 'Seven', 'Eight'], correct: 1 },
  { text: 'Which gas do plants absorb for photosynthesis?', choices: ['Oxygen', 'Nitrogen', 'Hydrogen', 'Carbon dioxide'], correct: 3 },
  { text: 'Who painted the Mona Lisa?', choices: ['Leonardo da Vinci', 'Michelangelo', 'Raphael', 'Rembrandt'], correct: 0 },
  { text: 'What is the hardest natural material?', choices: ['Quartz', 'Granite', 'Diamond', 'Iron'], correct: 2 },
  { text: 'In which country is the city of Rotterdam?', choices: ['Belgium', 'Germany', 'Denmark', 'Netherlands'], correct: 3 },
  { text: 'How many minutes are there in one day?', choices: ['1,240', '1,440', '1,640', '2,400'], correct: 1 },
  { text: 'What does a barometer measure?', choices: ['Air pressure', 'Wind speed', 'Humidity', 'Temperature'], correct: 0 },
  { text: 'Which instrument has 88 keys?', choices: ['Organ', 'Accordion', 'Piano', 'Harpsichord'], correct: 2 },
]
